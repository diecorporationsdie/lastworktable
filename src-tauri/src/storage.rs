//! Настройки: JSON-файл на namespace.
//!
//! Что здесь важно:
//!
//! - **Атомарная запись.** Раньше `fs::write` мог быть прерван, оставив
//!   обрезанный JSON, — и при следующем запуске IDE теряла все настройки
//!   раскладки. Теперь временный файл + `fsync` + `rename`.
//! - **Сериализация записей.** Два плагина, пишущих одновременно, раньше
//!   могли перетереть друг друга. Запись идёт под одним мьютексом.
//! - **Битый файл не убивает запуск.** Повреждённый JSON откладывается в
//!   `.corrupt-<время>.json`, а IDE стартует с пустыми настройками.
//! - **Предел размера.** Namespace на сотни мегабайт — это уже не настройки.
//! - **Точечные операции.** `storage_set`/`storage_delete` меняют один ключ,
//!   не перезаписывая весь объект: плагины не затирают данные друг друга.

use crate::error::{AppError, AppResult};
use crate::fs;
use parking_lot::Mutex;
use serde::Serialize;
use serde_json::{Map, Value};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime, State};

/// Больше этого namespace не читаем.
const MAX_NAMESPACE_BYTES: u64 = 32 * 1024 * 1024;

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct StorageInfo {
    pub namespace: String,
    pub path: String,
    pub size: u64,
    pub exists: bool,
}

/// Один мьютекс на все namespace: записи редкие (раскладка, настройки
/// плагинов), а гонка «прочитал — изменил — записал» между двумя плагинами
/// реальна.
#[derive(Default)]
pub struct StorageState {
    write_lock: Mutex<()>,
}

impl StorageState {
    fn guard(&self) -> parking_lot::MutexGuard<'_, ()> {
        self.write_lock.lock()
    }
}

fn storage_dir<R: Runtime>(app: &AppHandle<R>) -> AppResult<PathBuf> {
    let base = app
        .path()
        .app_config_dir()
        .map_err(|e| AppError::internal(e.to_string()))?;
    let dir = base.join("storage");
    std::fs::create_dir_all(&dir).map_err(|e| AppError::io(&dir, e))?;
    Ok(dir)
}

/// Namespace превращается в имя файла. Разрешены буквы, цифры, `.`, `-`, `_`;
/// остальное заменяется на `_`, чтобы `../../etc/passwd` не стал путём.
///
/// Windows молча отбрасывает хвостовые точки и пробелы, поэтому они кодируются
/// суффиксом `~<n>`, а не отрезаются: иначе `plugin.a.` и `plugin.a` попали бы
/// в один файл, и два плагина затирали бы настройки друг друга.
fn safe_name(namespace: &str) -> String {
    let mut out = String::with_capacity(namespace.len());
    for c in namespace.chars() {
        if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' {
            out.push(c);
        } else {
            out.push('_');
        }
    }

    if out.is_empty() {
        return "default".to_string();
    }

    // Имя из одних точек (`..`, `...`) ОС трактует как ссылку на каталог.
    if out.chars().all(|c| c == '.') {
        return format!("dots-{}", out.len());
    }

    let trimmed = out.trim_end_matches(['.', ' ']);
    let tail = out.len() - trimmed.len();
    if tail > 0 {
        // `~` в исходном имени невозможно (он заменяется на `_`), поэтому
        // суффикс не конфликтует с обычными именами.
        return format!("{trimmed}~{tail}");
    }
    out
}

fn storage_path<R: Runtime>(app: &AppHandle<R>, namespace: &str) -> AppResult<PathBuf> {
    Ok(storage_dir(app)?.join(format!("{}.json", safe_name(namespace))))
}

fn read_namespace(path: &Path) -> AppResult<Map<String, Value>> {
    if !path.is_file() {
        return Ok(Map::new());
    }

    let text = fs::read_text(path, MAX_NAMESPACE_BYTES)?.content;

    if text.trim().is_empty() {
        return Ok(Map::new());
    }

    match serde_json::from_str::<Value>(&text) {
        Ok(Value::Object(map)) => Ok(map),
        Ok(_) => {
            // Настройки обязаны быть объектом: массив или число — это либо
            // повреждение, либо чужая запись.
            quarantine(path);
            Ok(Map::new())
        }
        Err(e) => {
            log::error!("{}: битый JSON ({e}), файл отложен", path.display());
            quarantine(path);
            Ok(Map::new())
        }
    }
}

/// Откладывает повреждённый файл, чтобы не потерять данные молча.
fn quarantine(path: &Path) {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let backup = path.with_extension(format!("corrupt-{stamp}.json"));
    match std::fs::rename(path, &backup) {
        Ok(()) => log::warn!("повреждённые настройки сохранены как {}", backup.display()),
        Err(e) => log::error!("{}: не удалось отложить битый файл: {e}", path.display()),
    }
}

fn write_namespace(path: &Path, map: &Map<String, Value>) -> AppResult<()> {
    let text = serde_json::to_string(&Value::Object(map.clone()))?;
    fs::write_atomic(path, text.as_bytes())
}

// ---------------------------------------------------------------------------
// Команды
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn storage_read<R: Runtime>(
    app: AppHandle<R>,
    namespace: String,
) -> AppResult<Map<String, Value>> {
    read_namespace(&storage_path(&app, &namespace)?)
}

/// Полная замена содержимого. `merge` подмешивает к текущему состоянию вместо
/// замены — это защищает от потери ключей при параллельной работе плагинов.
#[tauri::command]
pub fn storage_write<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, StorageState>,
    namespace: String,
    data: Map<String, Value>,
    merge: Option<bool>,
) -> AppResult<()> {
    let path = storage_path(&app, &namespace)?;
    let _guard = state.guard();

    let payload = if merge.unwrap_or(false) {
        let mut current = read_namespace(&path)?;
        current.extend(data);
        current
    } else {
        data
    };

    write_namespace(&path, &payload)
}

/// Точечная запись одного ключа: не перетирает чужие изменения.
#[tauri::command]
pub fn storage_set<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, StorageState>,
    namespace: String,
    key: String,
    value: Value,
) -> AppResult<()> {
    let path = storage_path(&app, &namespace)?;
    let _guard = state.guard();

    let mut map = read_namespace(&path)?;
    map.insert(key, value);
    write_namespace(&path, &map)
}

/// Удаление ключа или всего namespace (`key` не передан).
#[tauri::command]
pub fn storage_delete<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, StorageState>,
    namespace: String,
    key: Option<String>,
) -> AppResult<()> {
    let path = storage_path(&app, &namespace)?;
    let _guard = state.guard();

    match key {
        Some(key) => {
            let mut map = read_namespace(&path)?;
            if map.remove(&key).is_none() {
                return Ok(());
            }
            write_namespace(&path, &map)
        }
        None => match std::fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(AppError::io(&path, e)),
        },
    }
}

#[tauri::command]
pub fn storage_info<R: Runtime>(app: AppHandle<R>, namespace: String) -> AppResult<StorageInfo> {
    let path = storage_path(&app, &namespace)?;
    let meta = std::fs::metadata(&path).ok();
    Ok(StorageInfo {
        namespace,
        path: path.to_string_lossy().to_string(),
        size: meta.as_ref().map(|m| m.len()).unwrap_or(0),
        exists: meta.is_some(),
    })
}

/// Список namespace с размерами — для панели «Данные плагинов».
#[tauri::command]
pub fn storage_list<R: Runtime>(app: AppHandle<R>) -> AppResult<Vec<StorageInfo>> {
    let dir = storage_dir(&app)?;
    let mut out = Vec::new();
    let readdir = std::fs::read_dir(&dir).map_err(|e| AppError::io(&dir, e))?;
    for entry in readdir.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        // Отложенные битые файлы (`*.corrupt-*.json`) — не namespace.
        if stem.contains(".corrupt-") {
            continue;
        }
        out.push(StorageInfo {
            namespace: stem.to_string(),
            path: path.to_string_lossy().to_string(),
            size: entry.metadata().map(|m| m.len()).unwrap_or(0),
            exists: true,
        });
    }
    out.sort_by(|a, b| a.namespace.cmp(&b.namespace));
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_sanitized() {
        assert_eq!(safe_name("plugin.editor"), "plugin.editor");
        // Разделители путей исчезают: `..` остаётся текстом, а не компонентом.
        assert_eq!(safe_name("../../etc/passwd"), ".._.._etc_passwd");
        assert!(!safe_name("../../etc/passwd").contains('/'));
        assert!(!safe_name("../../etc/passwd").contains('\\'));
        assert_eq!(safe_name("a/b\\c"), "a_b_c");
        assert_eq!(safe_name(".."), "dots-2");
        assert_eq!(safe_name(""), "default");
    }

    #[test]
    fn trailing_dots_are_trimmed_like_windows_does() {
        // Windows отбрасывает хвостовые точки: без кодирования `plugin.a` и
        // `plugin.a.` попали бы в один файл.
        assert_eq!(safe_name("plugin.a."), "plugin.a~1");
        // Пробел в имени заменяется на `_` — файл с хвостовым пробелом
        // Windows создать всё равно не даст.
        assert_eq!(safe_name("plugin.a "), "plugin.a_");
        assert_ne!(safe_name("plugin.a."), safe_name("plugin.a"));
    }

    #[test]
    fn dotted_names_cannot_collide() {
        // Главное свойство нормализации: два разных namespace не должны
        // оказаться в одном файле.
        assert_eq!(safe_name(".."), "dots-2");
        assert_eq!(safe_name("..."), "dots-3");
        assert_ne!(safe_name(".."), safe_name("..."));
        assert_ne!(safe_name("a"), safe_name("a."));
        assert_ne!(safe_name("a."), safe_name("a.."));
    }
}
