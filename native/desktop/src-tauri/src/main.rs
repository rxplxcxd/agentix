// Agentix Desktop: schlankes natives Fenster, das die gehostete App lädt (immer aktuell, gleiche Anmeldung).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("Agentix konnte nicht gestartet werden");
}
