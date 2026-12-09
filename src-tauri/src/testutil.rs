//! Утилиты для тестов: герметичные временные каталоги.
//!
//! Почему не `std::env::temp_dir()`: на некоторых машинах `%TEMP%` недоступен
//! для записи процессу тестов (политики ОС, антивирус, корпоративные ACL) —
//! и тогда падает весь набор тестов, хотя код исправен. Каталог внутри
//! `target/` всегда доступен тому, кто его собрал, и не засоряет систему.
//!
//! Каждый тест получает уникальный каталог: тесты идут параллельно, и общий
//! каталог давал бы «плавающие» падения.

#![cfg(test)]

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static COUNTER: AtomicU64 = AtomicU64::new(0);

/// Корень для временных каталогов тестов.
pub fn temp_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target").join("test-tmp")
}

/// Уникальный каталог на тест. Удаляется в `Drop`.
pub struct TempDir(PathBuf);

impl TempDir {
    pub fn new(tag: &str) -> Self {
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let unique = format!(
            "{tag}-{}-{}-{}",
            std::process::id(),
            std::thread::current().name().unwrap_or("t").replace([':', '\\', '/'], "_"),
            n
        );
        let dir = temp_root().join(unique);
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("не удалось создать каталог теста");
        Self(dir)
    }

    pub fn path(&self) -> &Path {
        &self.0
    }

    pub fn file(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
