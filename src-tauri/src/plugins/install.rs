//! Установка плагинов из `.zip` и управление их состоянием.
//!
//! Что здесь важно и почему:
//!
//! - **Архив — недоверенные данные.** Запись распаковывается во временный
//!   каталог, проверяется и только потом переносится на место. Иначе битый
//!   архив оставил бы полураспакованный плагин, который IDE попытается
//!   загрузить.
//! - **Побег из каталога закрыт.** В zip-архиве путь может содержать `..`
//!   или абсолютный путь. Такой архив отвергается целиком, а не «пропускается
//!   плохой файл»: частично распакованный плагин хуже, чем неустановленный.
//! - **Манифест проверяется до установки.** Плагин без `plugin.json`, с чужим
//!   `id` или без `entry` не устанавливается — и пользователь видит причину.
//! - **Замена атомарна.** Старая версия переименовывается в резервную, новая
//!   встаёт на её место, и только потом резервная удаляется. Сбой посередине
//!   не оставляет пользователя без плагина.
//! - **Включение/отключение — это файл.** Состояние хранится в
//!   `disabled.json` каталога плагинов, а не в памяти: после перезапуска IDE
//!   плагин остаётся отключённым.

use crate::error::{AppError, AppResult, ErrorCode};
use crate::paths;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::io::{Read, Seek};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime, State};

use super::PluginState;

/// Больше этого архив не считаем плагином: плагин — это текст и немного
/// ассетов, а не образ диска.
const MAX_ARCHIVE_BYTES: u64 = 64 * 1024 * 1024;
/// Предел распакованного размера: защита от «zip-бомбы».
const MAX_UNPACKED_BYTES: u64 = 256 * 1024 * 1024;
/// Предел числа файлов в архиве.
const MAX_FILES: usize = 5000;

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
    pub id: String,
    pub name: String,
    pub version: String,
    /// Путь, куда установлен плагин.
    pub path: String,
    /// Сколько файлов распаковано.
    pub files: usize,
    /// `true`, если поверх старой версии.
    pub replaced: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct DisabledList {
    ids: BTreeSet<String>,
}

/// Каталог пользовательских плагинов. Создаётся при первом обращении.
fn user_plugins_dir<R: Runtime>(app: &AppHandle<R>) -> AppResult<PathBuf> {
    let base = app
        .path()
        .app_config_dir()
        .map_err(|e| AppError::internal(e.to_string()))?;
    let dir = base.join("plugins");
    std::fs::create_dir_all(&dir).map_err(|e| AppError::io(&dir, e))?;
    Ok(dir)
}

fn disabled_path<R: Runtime>(app: &AppHandle<R>) -> AppResult<PathBuf> {
    Ok(user_plugins_dir(app)?.join("disabled.json"))
}

fn read_disabled<R: Runtime>(app: &AppHandle<R>) -> DisabledList {
    let Ok(path) = disabled_path(app) else {
        return DisabledList::default();
    };
    let Ok(text) = std::fs::read_to_string(&path) else {
        return DisabledList::default();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn write_disabled<R: Runtime>(app: &AppHandle<R>, list: &DisabledList) -> AppResult<()> {
    let path = disabled_path(app)?;
    let text = serde_json::to_string_pretty(list)
        .map_err(|e| AppError::internal(format!("disabled.json: {e}")))?;
    crate::fs::write_atomic(&path, text.as_bytes())
}

/// Привести путь из архива к безопасному относительному виду.
///
/// Отклоняет абсолютные пути, компоненты `..`, диски и ADS. Возвращает путь
/// с `/` — так он сравнивается единообразно.
fn safe_archive_path(raw: &str) -> Option<String> {
    let normalized = raw.replace('\\', "/");

    // Абсолютный путь отвергается до разбора компонентов: `/etc/passwd` после
    // `split('/')` дал бы `etc/passwd` и выглядел бы относительным.
    if normalized.starts_with('/') {
        return None;
    }
    // Диск `C:/…` и UNC `//server/share`.
    let bytes = normalized.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
        return None;
    }

    let mut out: Vec<&str> = Vec::new();

    for part in normalized.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            // Выход из каталога: архив отвергается целиком.
            return None;
        }
        // ADS `file:stream`, NUL.
        if part.contains(':') || part.contains('\0') {
            return None;
        }
        out.push(part);
    }

    if out.is_empty() {
        return None;
    }
    Some(out.join("/"))
}

/// Найти корень плагина внутри распакованного архива.
///
/// Архивы делают по-разному: `plugin.json` в корне, или всё в одной папке
/// (`my-plugin/plugin.json`), или даже во вложенной. Ищем манифест и берём
/// его каталог.
fn find_plugin_root(dir: &Path) -> AppResult<PathBuf> {
    let mut found: Vec<PathBuf> = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    let mut visited = 0usize;

    while let Some(current) = stack.pop() {
        visited += 1;
        if visited > 64 {
            break;
        }
        let Ok(readdir) = std::fs::read_dir(&current) else {
            continue;
        };
        for entry in readdir.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if path.file_name().and_then(|n| n.to_str()) == Some("plugin.json") {
                if let Some(parent) = path.parent() {
                    found.push(parent.to_path_buf());
                }
            }
        }
    }

    match found.len() {
        0 => Err(AppError::new(
            ErrorCode::InvalidArgument,
            "в архиве нет plugin.json — это не плагин LAST WORK TABLE",
        )),
        1 => Ok(found.remove(0)),
        _ => {
            let list = found
                .iter()
                .filter_map(|p| p.strip_prefix(dir).ok())
                .map(|p| p.display().to_string())
                .collect::<Vec<_>>()
                .join(", ");
            Err(AppError::new(
                ErrorCode::InvalidArgument,
                format!(
                    "в архиве несколько plugin.json ({list}). \
                     Плагин должен быть один: упакуйте папку плагина, а не несколько."
                ),
            ))
        }
    }
}

/// Проверить манифест установленного плагина.
///
/// Использует ту же проверку, что и сканер плагинов: иначе можно установить
/// то, что потом не загрузится.
fn validate_manifest(dir: &Path, folder_name: &str) -> AppResult<(String, String, String)> {
    let manifest_path = dir.join("plugin.json");
    let text = crate::fs::read_text(&manifest_path, 1024 * 1024)?.content;
    super::parse_manifest_for_install(folder_name, &text)
}

/// Распаковать архив во временный каталог.
fn extract_archive<R: Read + Seek>(reader: R, dest: &Path) -> AppResult<usize> {
    let mut zip = zip::ZipArchive::new(reader)
        .map_err(|e| AppError::new(ErrorCode::InvalidArgument, format!("битый zip: {e}")))?;

    if zip.len() > MAX_FILES {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            format!("в архиве {} файлов при лимите {MAX_FILES}", zip.len()),
        ));
    }

    let mut total: u64 = 0;
    let mut count = 0usize;

    for i in 0..zip.len() {
        let mut file = zip
            .by_index(i)
            .map_err(|e| AppError::internal(format!("zip: {e}")))?;

        // Каталоги пропускаем: структуру создаст запись файлов.
        if file.is_dir() {
            continue;
        }

        let Some(rel) = safe_archive_path(file.name()) else {
            return Err(AppError::new(
                ErrorCode::InvalidPath,
                format!("недопустимый путь в архиве: {}", file.name()),
            ));
        };

        total += file.size();
        if total > MAX_UNPACKED_BYTES {
            return Err(AppError::new(
                ErrorCode::TooLarge,
                format!(
                    "распакованный размер превысил {} МБ",
                    MAX_UNPACKED_BYTES / 1024 / 1024
                ),
            ));
        }

        // Собираем путь покомпонентно: `join` с абсолютным путём заменил бы базу.
        let mut target = dest.to_path_buf();
        for part in rel.split('/') {
            target.push(part);
        }

        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(|e| AppError::io(parent, e))?;
        }

        let mut out = std::fs::File::create(&target).map_err(|e| AppError::io(&target, e))?;
        std::io::copy(&mut file, &mut out).map_err(|e| AppError::io(&target, e))?;
        count += 1;
    }

    Ok(count)
}

/// Установить плагин из `.zip`.
///
/// `archive_path` — путь к архиву, выбранный пользователем в диалоге.
#[tauri::command]
pub fn plugins_install_zip<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    archive_path: String,
) -> AppResult<InstallResult> {
    let archive = PathBuf::from(&archive_path);
    if !archive.is_file() {
        return Err(AppError::new(
            ErrorCode::NotFound,
            format!("архив не найден: {archive_path}"),
        ));
    }
    let size = std::fs::metadata(&archive)
        .map_err(|e| AppError::io(&archive, e))?
        .len();
    if size > MAX_ARCHIVE_BYTES {
        return Err(AppError::new(
            ErrorCode::TooLarge,
            format!(
                "архив {size} байт при лимите {} МБ",
                MAX_ARCHIVE_BYTES / 1024 / 1024
            ),
        ));
    }

    let user_dir = user_plugins_dir(&app)?;

    // Временный каталог рядом с целевым: перенос на место должен быть
    // переименованием в пределах одного тома, иначе он станет копированием.
    let staging = user_dir.join(format!(".install-{}", unique_suffix()));
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir_all(&staging).map_err(|e| AppError::io(&staging, e))?;

    let outcome = (|| -> AppResult<InstallResult> {
        let file = std::fs::File::open(&archive).map_err(|e| AppError::io(&archive, e))?;
        let unpacked = extract_archive(file, &staging)?;

        let root = find_plugin_root(&staging)?;

        // Имя папки должно совпадать с id: сканер плагинов это проверяет.
        let manifest_path = root.join("plugin.json");
        let text = crate::fs::read_text(&manifest_path, 1024 * 1024)?.content;
        let raw_id: String = {
            let value: serde_json::Value = serde_json::from_str(&text).map_err(|e| {
                AppError::new(ErrorCode::InvalidArgument, format!("plugin.json: {e}"))
            })?;
            value
                .get("id")
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .ok_or_else(|| {
                    AppError::new(ErrorCode::InvalidArgument, "plugin.json: нет поля id")
                })?
        };

        paths::validate_plugin_id(&raw_id)?;
        let (id, name, version) = validate_manifest(&root, &raw_id)?;

        let target = user_dir.join(&id);
        let replaced = target.exists();

        // Атомарная замена: старая версия уходит в резерв, новая встаёт на место.
        let backup = user_dir.join(format!(".backup-{}-{}", id, unique_suffix()));
        if replaced {
            std::fs::rename(&target, &backup).map_err(|e| AppError::io(&target, e))?;
        }

        // Переносим каталог плагина (он может быть вложен в архив).
        let move_result: AppResult<()> = std::fs::rename(&root, &target)
            .map_err(|e| AppError::io(&root, e))
            .or_else(|rename_err| {
                // Между разными томами rename не работает — копируем.
                copy_dir(&root, &target)?;
                std::fs::remove_dir_all(&root)
                    .map_err(|e| AppError::io(&root, e))
                    .map_err(|_| rename_err)
            });

        if let Err(e) = move_result {
            // Возвращаем старую версию: пользователь не должен остаться без плагина.
            if replaced {
                let _ = std::fs::rename(&backup, &target);
            }
            return Err(e);
        }

        // Новая версия установлена — резерв больше не нужен.
        if replaced {
            let _ = std::fs::remove_dir_all(&backup);
        }

        log::info!(
            "плагин '{id}' установлен из {} (файлов: {unpacked}, замена: {replaced})",
            archive.display()
        );

        Ok(InstallResult {
            id,
            name,
            version,
            path: target.to_string_lossy().to_string(),
            files: unpacked,
            replaced,
        })
    })();

    // Временный каталог убираем всегда: при успехе он уже пуст (каталог
    // плагина переехал), при ошибке — содержит мусор.
    let _ = std::fs::remove_dir_all(&staging);

    // Кэш корней сбрасываем: следующий скан должен увидеть новый плагин.
    state.invalidate();
    outcome
}

/// Удалить пользовательский плагин.
///
/// Встроенные плагины не удаляются: они часть приложения, и их удаление
/// ломало бы IDE после обновления. Для них есть отключение.
#[tauri::command]
pub fn plugins_uninstall<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    plugin_id: String,
) -> AppResult<()> {
    paths::validate_plugin_id(&plugin_id)?;
    let user_dir = user_plugins_dir(&app)?;
    let target = user_dir.join(&plugin_id);

    if !target.is_dir() {
        return Err(AppError::new(
            ErrorCode::NotFound,
            format!(
                "плагин '{plugin_id}' не установлен пользователем \
                 (встроенные плагины удалить нельзя, их можно отключить)"
            ),
        ));
    }

    std::fs::remove_dir_all(&target).map_err(|e| AppError::io(&target, e))?;

    // Убираем из списка отключённых, чтобы мусор не копился.
    let mut disabled = read_disabled(&app);
    if disabled.ids.remove(&plugin_id) {
        let _ = write_disabled(&app, &disabled);
    }

    state.invalidate();
    log::info!("плагин '{plugin_id}' удалён");
    Ok(())
}

/// Включить или отключить плагин.
///
/// Отключение не удаляет файлы: это обратимая операция, и пользователь должен
/// вернуть плагин одной кнопкой.
#[tauri::command]
pub fn plugins_set_enabled<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    plugin_id: String,
    enabled: bool,
) -> AppResult<Vec<String>> {
    paths::validate_plugin_id(&plugin_id)?;

    let mut disabled = read_disabled(&app);
    if enabled {
        disabled.ids.remove(&plugin_id);
    } else {
        disabled.ids.insert(plugin_id.clone());
    }
    write_disabled(&app, &disabled)?;

    state.invalidate();
    log::info!(
        "плагин '{plugin_id}' {}",
        if enabled { "включён" } else { "отключён" }
    );
    Ok(disabled.ids.into_iter().collect())
}

/// Список отключённых плагинов.
#[tauri::command]
pub fn plugins_disabled<R: Runtime>(app: AppHandle<R>) -> Vec<String> {
    read_disabled(&app).ids.into_iter().collect()
}

/// Проверить, не отключён ли плагин. Используется сканером.
pub fn is_disabled<R: Runtime>(app: &AppHandle<R>, plugin_id: &str) -> bool {
    read_disabled(app).ids.contains(plugin_id)
}

/// Каталог пользовательских плагинов — для показа в UI.
#[tauri::command]
pub fn plugins_user_dir<R: Runtime>(app: AppHandle<R>) -> AppResult<String> {
    Ok(user_plugins_dir(&app)?.to_string_lossy().to_string())
}

// ---------------------------------------------------------------------------
// Вспомогательное
// ---------------------------------------------------------------------------

fn unique_suffix() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("{stamp}-{n}")
}

/// Рекурсивное копирование каталога (фолбэк для разных томов).
fn copy_dir(from: &Path, to: &Path) -> AppResult<()> {
    std::fs::create_dir_all(to).map_err(|e| AppError::io(to, e))?;
    for entry in std::fs::read_dir(from)
        .map_err(|e| AppError::io(from, e))?
        .flatten()
    {
        let path = entry.path();
        let target = to.join(entry.file_name());
        if path.is_dir() {
            copy_dir(&path, &target)?;
        } else {
            std::fs::copy(&path, &target).map_err(|e| AppError::io(&target, e))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn archive_paths_reject_escapes() {
        assert!(safe_archive_path("plugin.json").is_some());
        assert!(safe_archive_path("lib/util.js").is_some());
        assert!(safe_archive_path("./lib/util.js").is_some());

        // Побег из каталога.
        assert!(safe_archive_path("../evil.js").is_none());
        assert!(safe_archive_path("lib/../../evil.js").is_none());
        // Абсолютный путь.
        assert!(safe_archive_path("/etc/passwd").is_none());
        assert!(safe_archive_path("C:\\Windows\\win.ini").is_none());
        // ADS.
        assert!(safe_archive_path("file.txt:stream").is_none());
        // Пустой.
        assert!(safe_archive_path("").is_none());
        assert!(safe_archive_path("./").is_none());
    }

    #[test]
    fn archive_paths_normalize_separators() {
        assert_eq!(
            safe_archive_path("lib\\util.js").as_deref(),
            Some("lib/util.js")
        );
        assert_eq!(safe_archive_path("./a/./b.js").as_deref(), Some("a/b.js"));
    }

    #[test]
    fn find_plugin_root_handles_flat_and_nested() {
        let base = crate::testutil::TempDir::new("zip-root");

        // Плоский архив: plugin.json в корне.
        let flat = base.file("flat");
        std::fs::create_dir_all(&flat).unwrap();
        std::fs::write(flat.join("plugin.json"), "{}").unwrap();
        assert_eq!(find_plugin_root(&flat).unwrap(), flat);

        // Вложенный: всё внутри папки плагина.
        let nested = base.file("nested");
        std::fs::create_dir_all(nested.join("my-plugin")).unwrap();
        std::fs::write(nested.join("my-plugin/plugin.json"), "{}").unwrap();
        assert_eq!(
            find_plugin_root(&nested).unwrap(),
            nested.join("my-plugin")
        );
    }

    #[test]
    fn find_plugin_root_rejects_missing_manifest() {
        let base = crate::testutil::TempDir::new("zip-no-manifest");
        let dir = base.file("empty");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("index.js"), "").unwrap();
        assert!(find_plugin_root(&dir).is_err());
    }

    #[test]
    fn find_plugin_root_rejects_multiple_manifests() {
        let base = crate::testutil::TempDir::new("zip-multi");
        let dir = base.file("multi");
        std::fs::create_dir_all(dir.join("a")).unwrap();
        std::fs::create_dir_all(dir.join("b")).unwrap();
        std::fs::write(dir.join("a/plugin.json"), "{}").unwrap();
        std::fs::write(dir.join("b/plugin.json"), "{}").unwrap();
        assert!(find_plugin_root(&dir).is_err());
    }
}
