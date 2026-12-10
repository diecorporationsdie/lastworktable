//! Интеграция с проводником Windows: «Открыть в LAST WORK TABLE».
//!
//! ## Три уровня интеграции
//!
//! 1. **Установщик** (`windows/hooks.nsh`) — прописывает ключи сразу после
//!    установки. Это главный путь: пользователь ставит `.msi`/`.exe` и пункт
//!    меню появляется сам, как в VS Code.
//! 2. **Первый запуск** (`auto_integrate`) — страховка для портативной
//!    сборки, где установщика не было.
//! 3. **Команда в меню** — включить или выключить вручную.
//!
//! ## Почему HKCU, а не HKLM
//!
//! `HKEY_CURRENT_USER\Software\Classes` не требует прав администратора и
//! действует только для текущего пользователя. Писать в `HKLM` значит
//! просить UAC при каждой установке.
//!
//! ## Почему пути к exe в кавычках
//!
//! Путь может содержать пробелы (`C:\Program Files\…`). В реестре команда —
//! строка, которую Windows разбирает как командную строку, поэтому exe
//! оборачивается в кавычки, а `%1`/`%V` подставляются как есть.

use crate::error::{AppError, AppResult};
use serde::Serialize;
use tauri::Manager;

/// Пункт меню на папке.
const DIR_KEY: &str = r"Software\Classes\Directory\shell\LAST_WORK_TABLE";
/// Пункт меню на файле.
const FILE_KEY: &str = r"Software\Classes\*\shell\LAST_WORK_TABLE";
/// Пункт меню на фоне папки (клик по пустому месту внутри папки).
const BACKGROUND_KEY: &str = r"Software\Classes\Directory\Background\shell\LAST_WORK_TABLE";

const MENU_LABEL: &str = "Открыть в LAST WORK TABLE";

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ShellIntegration {
    /// `true` — пункт меню зарегистрирован.
    pub installed: bool,
    /// Путь к exe, который прописан в реестре.
    pub exe: String,
    /// Ключи реестра, которые используются.
    pub keys: Vec<String>,
}

/// Текущий путь к исполняемому файлу.
fn exe_path() -> AppResult<String> {
    std::env::current_exe()
        .map(|p| p.to_string_lossy().to_string())
        .map_err(|e| AppError::internal(format!("не удалось определить путь к exe: {e}")))
}

/// Записать пункты меню в реестр текущего пользователя.
///
/// Общая часть для команды и автоинтеграции: различается только источник
/// решения, а не сама запись.
#[cfg(windows)]
fn write_registry(exe: &str) -> AppResult<()> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);

    // `%1` — объект (папка или файл), `%V` — путь к папке для фона.
    let targets = [
        (DIR_KEY, "%1"),
        (BACKGROUND_KEY, "%V"),
        (FILE_KEY, "%1"),
    ];

    for (key, arg) in targets {
        let command = format!("\"{exe}\" \"{arg}\"");
        let (entry, _) = hkcu
            .create_subkey(key)
            .map_err(|e| AppError::io(std::path::Path::new(key), e))?;
        entry
            .set_value("", &MENU_LABEL)
            .map_err(|e| AppError::internal(format!("{key}: {e}")))?;
        // Иконка приложения в меню: так пункт узнаваем.
        entry
            .set_value("Icon", &exe)
            .map_err(|e| AppError::internal(format!("{key}: {e}")))?;

        let (cmd, _) = entry
            .create_subkey("command")
            .map_err(|e| AppError::internal(format!("{key}\\command: {e}")))?;
        cmd.set_value("", &command)
            .map_err(|e| AppError::internal(format!("{key}\\command: {e}")))?;
    }

    Ok(())
}

/// Установить интеграцию в контекстное меню.
#[tauri::command]
pub fn shell_integrate(app: tauri::AppHandle) -> AppResult<ShellIntegration> {
    let exe = exe_path()?;

    #[cfg(windows)]
    write_registry(&exe)?;

    #[cfg(not(windows))]
    {
        return Err(AppError::new(
            crate::error::ErrorCode::Unsupported,
            "интеграция с контекстным меню реализована только для Windows",
        ));
    }

    remember(app, true);
    log::info!("пункт «Открыть в LAST WORK TABLE» добавлен в контекстное меню: {exe}");

    Ok(ShellIntegration {
        installed: true,
        exe,
        keys: vec![DIR_KEY.to_string(), FILE_KEY.to_string(), BACKGROUND_KEY.to_string()],
    })
}

/// Запомнить выбор пользователя после ручного включения или выключения.
///
/// Без этого маркер автоинтеграции не отражал бы реальность: пользователь
/// выключил пункт, а IDE при следующем запуске поставила бы его обратно.
fn remember(app: tauri::AppHandle, enabled: bool) {
    use tauri::Manager;
    if let Ok(dir) = app.path().app_config_dir() {
        let _ = std::fs::create_dir_all(&dir);
        remember_choice(&dir, enabled);
    }
}

/// Удалить интеграцию из контекстного меню.
#[tauri::command]
pub fn shell_unintegrate(app: tauri::AppHandle) -> AppResult<()> {
    #[cfg(windows)]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        for key in [DIR_KEY, FILE_KEY, BACKGROUND_KEY] {
            // Отсутствие ключа — не ошибка: цель достигнута.
            match hkcu.delete_subkey_all(key) {
                Ok(()) => log::info!("удалён ключ реестра: {key}"),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(AppError::internal(format!("{key}: {e}"))),
            }
        }
        remember(app, false);
        Ok(())
    }

    #[cfg(not(windows))]
    {
        Err(AppError::new(
            crate::error::ErrorCode::Unsupported,
            "интеграция с контекстным меню реализована только для Windows",
        ))
    }
}

/// Проверить, установлена ли интеграция.
#[tauri::command]
pub fn shell_integration_status() -> AppResult<ShellIntegration> {
    let exe = exe_path()?;

    #[cfg(windows)]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let installed = [DIR_KEY, FILE_KEY, BACKGROUND_KEY]
            .iter()
            .all(|key| hkcu.open_subkey(key).is_ok());

        Ok(ShellIntegration {
            installed,
            exe,
            keys: vec![DIR_KEY.to_string(), FILE_KEY.to_string(), BACKGROUND_KEY.to_string()],
        })
    }

    #[cfg(not(windows))]
    {
        Ok(ShellIntegration {
            installed: false,
            exe,
            keys: Vec::new(),
        })
    }
}

/// Имя файла-маркера: «интеграцию уже настраивали».
const MARKER: &str = "shell-integration.json";

/// Первый запуск: прописать пункт меню, если этого ещё не делали.
///
/// Зачем: установщик ставит ключи сам, но портативная сборка установщика не
/// имеет — там пункт меню не появится никогда. Здесь это исправляется один
/// раз, а маркер не даёт «возвращать» пункт после того, как пользователь
/// осознанно его выключил.
///
/// Возвращает `true`, если интеграция была добавлена сейчас.
pub fn auto_integrate(config_dir: &std::path::Path) -> bool {
    let marker = config_dir.join(MARKER);
    if marker.is_file() {
        return false;
    }

    #[cfg(windows)]
    {
        let Ok(exe) = exe_path() else {
            return false;
        };
        match write_registry(&exe) {
            Ok(()) => {
                log::info!("первый запуск: пункт «Открыть в LAST WORK TABLE» добавлен в меню проводника");
            }
            Err(e) => {
                // Не смогли — не страшно: есть команда в меню IDE.
                log::warn!("не удалось добавить пункт в контекстное меню: {e}");
            }
        }
    }

    // Маркер ставим в любом случае: повторять попытку при каждом запуске
    // значит спамить в лог и мешать пользователю, который выключил пункт.
    let body = serde_json::json!({ "auto": true });
    let _ = crate::fs::write_atomic(&marker, body.to_string().as_bytes());
    true
}

/// Запомнить, что пользователь выключил интеграцию вручную.
///
/// Маркер автоинтеграции уже стоит, но пусть будет явная запись: по ней видно,
/// что пункт убрали осознанно, а не потеряли.
pub fn remember_choice(config_dir: &std::path::Path, enabled: bool) {
    let marker = config_dir.join(MARKER);
    let body = serde_json::json!({ "auto": false, "enabled": enabled });
    let _ = crate::fs::write_atomic(&marker, body.to_string().as_bytes());
}

/// Путь, переданный приложению аргументом командной строки.
///
/// Проводник передаёт `%1` — путь к папке или файлу. Если это папка, IDE
/// открывает её как проект; если файл — открывает проект его родителя.
pub fn path_from_args() -> Option<String> {
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        // Флаги Tauri пропускаем: `--` и всё после него — наши аргументы.
        if arg == "--" {
            return args.next();
        }
        if arg.starts_with('-') {
            continue;
        }
        return Some(arg);
    }
    None
}

/// Состояние запуска: путь, с которым открылось приложение.
///
/// Путь хранится по метке окна: у каждого окна свой проект. Без этого второе
/// окно забирало бы путь первого и открывало чужой проект.
#[derive(Default)]
pub struct LaunchState {
    /// Путь из командной строки по метке окна.
    ///
    /// `pub`, потому что выставляется в `lib.rs` до того, как состояние заберут.
    pub paths: std::sync::Mutex<std::collections::HashMap<String, String>>,
}

impl LaunchState {
    /// Положить путь для окна с этой меткой.
    pub fn put(&self, label: &str, path: String) {
        if let Ok(mut guard) = self.paths.lock() {
            guard.insert(label.to_string(), path);
        }
    }

    /// Забрать путь конкретного окна (однократно).
    pub fn take(&self, label: &str) -> Option<String> {
        self.paths.lock().ok().and_then(|mut guard| guard.remove(label))
    }
}

/// Путь, с которым запущено окно (для «Открыть в LAST WORK TABLE»).
///
/// Возвращает `null`, если окно открыто без аргумента.
#[tauri::command]
pub fn shell_launch_path(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, LaunchState>,
) -> Option<String> {
    state.take(window.label())
}

/// Открыть новое окно IDE, по возможности с проектом.
///
/// Зачем отдельное окно, а не фокус на существующем: пользователь запускает
/// «Открыть в LAST WORK TABLE» на другом проекте и ждёт вторую IDE. Поднять
/// старое окно значило бы подменить проект в нём — и потерять открытые
/// вкладки первого.
///
/// Окно создаётся по образцу `main` из конфигурации: те же размеры,
/// `decorations: false` (у IDE свой заголовок) и та же страница. Метка —
/// `main-2`, `main-3`…: на `main` завязаны восстановление раскладки и
/// заголовок окна, и переиспользовать её для второго окна нельзя.
pub fn open_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>, path: Option<String>) {
    let counter = app.state::<WindowCounter>();
    let label = counter.next_label();

    // Путь кладём ДО создания окна: страница при загрузке сразу спросит его
    // командой `shell_launch_path`, и окно должно успеть получить свой проект.
    if let Some(value) = path.clone() {
        app.state::<LaunchState>().put(&label, value);
    }

    let url = tauri::WebviewUrl::App("index.html".into());
    let builder = tauri::WebviewWindowBuilder::new(app, &label, url)
        .title("LAST WORK TABLE")
        .inner_size(1280.0, 800.0)
        .min_inner_size(800.0, 500.0)
        .decorations(false)
        .resizable(true);

    match builder.build() {
        Ok(window) => {
            let _ = window.set_focus();
            log::info!("открыто новое окно «{label}», путь {:?}", path);
        }
        Err(e) => {
            // Окно не создалось — путь остался бы висеть в состоянии и попал
            // бы в следующее окно. Убираем.
            app.state::<LaunchState>().take(&label);
            log::error!("не удалось открыть окно «{label}»: {e}");
        }
    }
}

/// Счётчик окон: каждое новое окно получает свой номер.
///
/// Зачем не `get_webview_window("main")`: при повторном запуске из проводника
/// нужно НОВОЕ окно, а не фокус на существующем. Пользователь открывает второй
/// проект и ждёт вторую IDE рядом с первой.
#[derive(Default)]
pub struct WindowCounter {
    next: std::sync::atomic::AtomicUsize,
}

impl WindowCounter {
    /// Метка для следующего окна: `main`, `main-2`, `main-3`…
    ///
    /// Первое окно остаётся `main`: на эту метку завязаны заголовок окна и
    /// восстановление раскладки, и менять её значило бы ломать совместимость
    /// с уже сохранёнными настройками.
    pub fn next_label(&self) -> String {
        let n = self
            .next
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        if n == 0 {
            "main".to_string()
        } else {
            format!("main-{}", n + 1)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_label_is_human_readable() {
        assert!(MENU_LABEL.contains("LAST WORK TABLE"));
        assert!(!MENU_LABEL.contains('%'));
    }

    #[test]
    fn registry_keys_target_expected_classes() {
        assert!(DIR_KEY.contains("Directory\\shell"));
        assert!(FILE_KEY.contains("*\\shell"));
        assert!(BACKGROUND_KEY.contains("Background"));
    }

    #[test]
    fn marker_prevents_repeated_auto_integration() {
        let base = crate::testutil::TempDir::new("shell-marker");
        let dir = base.file("config");
        std::fs::create_dir_all(&dir).unwrap();

        // Первый вызов ставит маркер и возвращает `true`.
        assert!(auto_integrate(&dir));
        // Второй — уже нет: иначе выключенный пункт возвращался бы при каждом
        // запуске IDE.
        assert!(!auto_integrate(&dir));
    }

    #[test]
    fn remember_choice_survives_restart() {
        let base = crate::testutil::TempDir::new("shell-choice");
        let dir = base.file("config");
        std::fs::create_dir_all(&dir).unwrap();

        remember_choice(&dir, false);
        // Маркер есть — автоинтеграция больше не сработает.
        assert!(!auto_integrate(&dir));
    }
}
