//! Rust code shared by VideoEdit and SlideEdit.
//!
//! An app registers the Tauri commands by path:
//! `tauri::generate_handler![edit_shared::fonts::system_fonts, edit_shared::video_index::video_index, ...]`.

pub mod audio;
pub mod cache;
pub mod encode;
pub mod ffmpeg;
pub mod files;
pub mod fonts;
pub mod session;
pub mod video_index;
