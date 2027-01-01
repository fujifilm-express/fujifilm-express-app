//! Pruebas de integración del motor, en un solo binario.
//! `clippy.toml` ya permite `unwrap` en las pruebas, pero no en las funciones que las ayudan.
#![allow(clippy::unwrap_used, clippy::panic)]

mod away;
mod backup;
mod canvas;
mod darkroom;
mod develop;
mod double;
mod editors;
mod importer;
mod layouts;
mod library;
mod mobile;
mod presets;
mod raw;
mod recipes;
mod support;
mod text;
mod trash;
mod update;
mod xraw;
