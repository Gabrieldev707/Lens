use tauri::{WebviewUrl, WebviewWindowBuilder};

#[cfg(not(dev))]
use tauri::{ipc::CapabilityBuilder, Manager, Url};

/// Fixed so the local API can allowlist the origin in CORS (services/api/src/app.ts).
#[cfg(not(dev))]
const LOCALHOST_PORT: u16 = 14210;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();

    // Release builds are served over http://localhost instead of tauri://localhost:
    // YouTube rejects embeds whose parent has no HTTP referrer (error 153, ADR-002).
    #[cfg(not(dev))]
    let builder = builder.plugin(tauri_plugin_localhost::Builder::new(LOCALHOST_PORT).build());

    builder
        .setup(|app| {
            #[cfg(dev)]
            let url = WebviewUrl::App(std::path::PathBuf::from("/"));

            #[cfg(not(dev))]
            let url = {
                let url: Url = format!("http://localhost:{LOCALHOST_PORT}").parse()?;
                app.add_capability(
                    CapabilityBuilder::new("localhost")
                        .remote(url.to_string())
                        .window("main"),
                )?;
                WebviewUrl::External(url)
            };

            let window = WebviewWindowBuilder::new(app, "main", url)
                .title("LENS")
                .inner_size(1440.0, 900.0)
                .min_inner_size(1100.0, 680.0)
                .theme(Some(tauri::Theme::Dark));

            #[cfg(target_os = "macos")]
            let window = window
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true);

            window.build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running LENS");
}
