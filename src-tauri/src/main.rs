#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs::OpenOptions;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(target_os = "windows")]
#[link(name = "dwmapi")]
extern "system" {
    fn DwmSetWindowAttribute(
        hwnd: isize,
        dw_attribute: u32,
        pv_attribute: *const std::ffi::c_void,
        cb_attribute: u32,
    ) -> i32;
}

/// On Windows 11, clears the subtle 1px DWM border color & system corner rounding on
/// pure frameless (`resizable: false`, `decorations: false`) windows WITHOUT ever
/// disabling DWM non-client rendering (disabling NCRENDERING causes the classic blue titlebar!).
#[cfg(target_os = "windows")]
fn clean_win11_frameless(win: &WebviewWindow) {
    if let Ok(hwnd) = win.hwnd() {
        let raw = hwnd.0 as isize;
        unsafe {
            // DWMWA_WINDOW_CORNER_PREFERENCE = 33 -> DWMWCP_DONOTROUND = 1
            let corner: u32 = 1;
            let _ = DwmSetWindowAttribute(
                raw,
                33,
                &corner as *const u32 as *const std::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
            // DWMWA_BORDER_COLOR = 34 -> DWMWA_COLOR_NONE = 0xFFFFFFFE
            let border_none: u32 = 0xFFFF_FFFE;
            let _ = DwmSetWindowAttribute(
                raw,
                34,
                &border_none as *const u32 as *const std::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn clean_win11_frameless(_win: &WebviewWindow) {}

struct KernelChild(Mutex<Option<Child>>);
struct LatestCard(Mutex<Option<serde_json::Value>>);
struct IslandExpanded(AtomicBool);
struct IslandAnchor(Mutex<Option<(f64, f64)>>); // (center_x, top_y) in logical px

// Tight, exact WYSIWYG dimensions (zero wasted outer padding!)
const COMPACT_W: f64 = 264.0;
const COMPACT_H: f64 = 42.0;
const STATUS_W: f64 = 404.0;
const STATUS_H: f64 = 42.0;
const EXPANDED_W: f64 = 556.0;
const EXPANDED_H: f64 = 228.0;

fn diag_log(msg: &str) {
    let p = std::env::temp_dir().join("xiaohulu-v2.log");
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(p) {
        let _ = writeln!(f, "{}", msg);
    }
}

fn ui_state_path() -> Option<PathBuf> {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .ok()?;
    Some(PathBuf::from(home).join(".xiaohulu").join("ui-state.json"))
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct UiStateFile {
    island_center_x: Option<f64>,
    island_top_y: Option<f64>,
}

fn load_island_anchor() -> Option<(f64, f64)> {
    let path = ui_state_path()?;
    let raw = std::fs::read_to_string(path).ok()?;
    let st: UiStateFile = serde_json::from_str(&raw).ok()?;
    Some((st.island_center_x?, st.island_top_y?))
}

fn save_island_anchor_disk(cx: f64, y: f64) {
    if let Some(path) = ui_state_path() {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let st = UiStateFile {
            island_center_x: Some(cx.round()),
            island_top_y: Some(y.round()),
        };
        if let Ok(raw) = serde_json::to_string_pretty(&st) {
            let _ = std::fs::write(path, raw);
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NoteWindowSpec {
    id: String,
    title: String,
    #[serde(default)]
    x: f64,
    #[serde(default)]
    y: f64,
    #[serde(default = "default_note_w")]
    width: f64,
    #[serde(default = "default_note_h")]
    height: f64,
    #[serde(default)]
    always_on_top: bool,
    #[serde(default = "default_true")]
    visible: bool,
}

fn default_note_w() -> f64 {
    280.0
}
fn default_note_h() -> f64 {
    230.0
}
fn default_true() -> bool {
    true
}

fn locate_kernel_server() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("dist").join("kernel").join("server.cjs"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("dist").join("kernel").join("server.cjs"));
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("dist").join("kernel").join("server.cjs"));
            for anc in dir.ancestors().take(5) {
                candidates.push(anc.join("dist").join("kernel").join("server.cjs"));
            }
        }
    }
    candidates.into_iter().find(|p| p.exists())
}

const EXPECTED_KERNEL_VERSION: &str = "2.10.1";

fn probe_running_kernel() -> Option<(Option<String>, Option<u32>)> {
    let mut stream = TcpStream::connect_timeout(
        &"127.0.0.1:17865".parse().unwrap(),
        Duration::from_millis(300),
    )
    .ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
    stream
        .write_all(b"GET /api/health HTTP/1.0\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
        .ok()?;
    let mut resp = String::new();
    let _ = stream.read_to_string(&mut resp);
    let body = resp.split("\r\n\r\n").nth(1).unwrap_or("");
    let val: serde_json::Value = serde_json::from_str(body).ok()?;
    let ver = val.get("version").and_then(|v| v.as_str()).map(|s| s.to_string());
    let pid = val.get("pid").and_then(|v| v.as_u64()).map(|n| n as u32);
    Some((ver, pid))
}

fn ensure_kernel_running() -> Option<Child> {
    if let Some((ver, pid)) = probe_running_kernel() {
        if ver.as_deref() == Some(EXPECTED_KERNEL_VERSION) {
            return None;
        }
        // Stale kernel process from an older build is still occupying port 17865 — replace it cleanly!
        diag_log(&format!(
            "stale kernel detected (version={:?}, expected={}), restarting pid={:?}",
            ver, EXPECTED_KERNEL_VERSION, pid
        ));
        if let Some(old_pid) = pid {
            #[cfg(target_os = "windows")]
            {
                let mut kill_cmd = Command::new("taskkill");
                kill_cmd
                    .args(["/PID", &old_pid.to_string(), "/F"])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .creation_flags(CREATE_NO_WINDOW);
                let _ = kill_cmd.status();
            }
            std::thread::sleep(Duration::from_millis(380));
        }
    }

    let script = locate_kernel_server()?;
    let mut cmd = Command::new("node");
    cmd.arg(&script)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(root) = script.parent().and_then(|p| p.parent()).and_then(|p| p.parent()) {
        cmd.current_dir(root);
    }
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    cmd.spawn().ok()
}

fn apply_island_mode(app: &AppHandle, mode: &str, emit_expanded: Option<bool>) {
    let expanded = mode == "expanded";
    if let Some(st) = app.try_state::<IslandExpanded>() {
        st.0.store(expanded, Ordering::SeqCst);
    }

    let (w, h) = match mode {
        "expanded" => (EXPANDED_W, EXPANDED_H),
        "status" => (STATUS_W, STATUS_H),
        _ => (COMPACT_W, COMPACT_H),
    };

    if let Some(win) = app.get_webview_window("island") {
        // NEVER toggle set_resizable(true) on Windows — SetWindowPos / set_size works directly
        // on pure WS_POPUP borderless windows without ever introducing WS_THICKFRAME!
        let _ = win.set_size(LogicalSize::new(w, h));

        if let Ok(Some(monitor)) = win.current_monitor().or_else(|_| win.primary_monitor()) {
            let scale = monitor.scale_factor();
            let mon_pos = monitor.position();
            let mon_size = monitor.size();
            let mon_x = mon_pos.x as f64 / scale;
            let mon_y = mon_pos.y as f64 / scale;
            let mon_w = mon_size.width as f64 / scale;
            let mon_h = mon_size.height as f64 / scale;

            let saved = app
                .try_state::<IslandAnchor>()
                .and_then(|s| s.0.lock().ok().and_then(|g| *g));

            let (cx, ty) = saved.unwrap_or((mon_x + mon_w / 2.0, mon_y + 8.0));
            let x = (cx - w / 2.0).clamp(mon_x + 6.0, (mon_x + mon_w - w - 6.0).max(mon_x + 6.0));
            let y = ty.clamp(mon_y + 2.0, (mon_y + mon_h - h - 48.0).max(mon_y + 2.0));
            let _ = win.set_position(LogicalPosition::new(x, y));
        }

        clean_win11_frameless(&win);
        let _ = win.show();
        if expanded {
            let _ = win.set_focus();
        }
        diag_log(&format!(
            "island mode={} -> pos={:?} size={:?}",
            mode,
            win.outer_position(),
            win.inner_size()
        ));
        if let Some(flag) = emit_expanded {
            let _ = win.emit("island:state", flag);
        }
    }
}

fn toggle_island(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("island") {
        if !win.is_visible().unwrap_or(true) {
            apply_island_mode(app, "expanded", Some(true));
            return;
        }
    }
    let cur = app
        .try_state::<IslandExpanded>()
        .map(|s| s.0.load(Ordering::SeqCst))
        .unwrap_or(false);
    let next_mode = if cur { "compact" } else { "expanded" };
    apply_island_mode(app, next_mode, Some(!cur));
}

#[tauri::command]
async fn set_island_mode(app: AppHandle, mode: String) {
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        apply_island_mode(&app_clone, &mode, None);
    });
}

#[tauri::command]
async fn set_island_expanded(app: AppHandle, expanded: bool) {
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        apply_island_mode(&app_clone, if expanded { "expanded" } else { "compact" }, None);
    });
}

#[tauri::command]
async fn hide_island(app: AppHandle) {
    if let Some(st) = app.try_state::<IslandExpanded>() {
        st.0.store(false, Ordering::SeqCst);
    }
    if let Some(win) = app.get_webview_window("island") {
        let _ = win.hide();
        diag_log("island hidden by user");
    }
}

#[tauri::command]
async fn save_island_position(app: AppHandle) {
    if let Some(win) = app.get_webview_window("island") {
        if let (Ok(pos), Ok(size), Ok(scale)) = (win.outer_position(), win.inner_size(), win.scale_factor()) {
            let lx = pos.x as f64 / scale;
            let ly = pos.y as f64 / scale;
            let lw = size.width as f64 / scale;
            let cx = lx + lw / 2.0;
            if let Some(anchor) = app.try_state::<IslandAnchor>() {
                if let Ok(mut g) = anchor.0.lock() {
                    *g = Some((cx, ly));
                }
            }
            save_island_anchor_disk(cx, ly);
        }
    }
}

/// Smooth WYSIWYG programmatic window resize/move for frameless borderless windows
/// (Sticky Notes & Live Cards) — zero WS_THICKFRAME, zero DWM frame!
#[tauri::command]
async fn set_window_bounds(
    app: AppHandle,
    label: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) {
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(win) = app_clone.get_webview_window(&label) {
            let w = width.max(190.0);
            let h = height.max(130.0);
            let _ = win.set_position(LogicalPosition::new(x, y));
            let _ = win.set_size(LogicalSize::new(w, h));
        }
    });
}

#[tauri::command]
async fn read_clipboard_text() -> String {
    arboard::Clipboard::new()
        .and_then(|mut cb| cb.get_text())
        .unwrap_or_default()
}

#[tauri::command]
async fn get_latest_live_card(
    state: tauri::State<'_, LatestCard>,
) -> Result<Option<serde_json::Value>, String> {
    Ok(state.0.lock().ok().and_then(|g| g.clone()))
}

#[tauri::command]
async fn show_live_card(
    app: AppHandle,
    state: tauri::State<'_, LatestCard>,
    payload: serde_json::Value,
) -> Result<(), String> {
    if let Ok(mut guard) = state.0.lock() {
        *guard = Some(payload.clone());
    }

    let card_w = 468.0;
    let card_h = 416.0;

    if let Some(win) = app.get_webview_window("card") {
        clean_win11_frameless(&win);
        let _ = win.show();
        let _ = win.emit("card:show", payload);
        diag_log("live card reused & shown");
        return Ok(());
    }

    let mut x = 780.0;
    let mut y = 68.0;
    if let Some(isl) = app.get_webview_window("island") {
        if let Ok(Some(monitor)) = isl.current_monitor().or_else(|_| isl.primary_monitor()) {
            let scale = monitor.scale_factor();
            let mon_pos = monitor.position();
            let mon_size = monitor.size();
            let logical_w = mon_size.width as f64 / scale;
            x = (mon_pos.x as f64 / scale) + (logical_w - card_w - 20.0).max(20.0);
            y = (mon_pos.y as f64 / scale) + 64.0;
        }
    }

    // Pure frameless borderless window (`resizable(false)` avoids WS_THICKFRAME;
    // React provides WYSIWYG 8-direction edge/corner resize handles right on the visible edge!)
    let win = WebviewWindowBuilder::new(&app, "card", WebviewUrl::App("index.html#card".into()))
        .title("小葫芦活卡片")
        .inner_size(card_w, card_h)
        .position(x, y)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .build()
        .map_err(|e| e.to_string())?;

    clean_win11_frameless(&win);
    let _ = win.emit("card:show", payload);
    diag_log("live card created & shown");
    Ok(())
}

#[tauri::command]
async fn update_live_card(
    app: AppHandle,
    state: tauri::State<'_, LatestCard>,
    payload: serde_json::Value,
) -> Result<(), String> {
    if let Ok(mut guard) = state.0.lock() {
        *guard = Some(payload.clone());
    }
    if let Some(win) = app.get_webview_window("card") {
        let _ = win.emit("card:update", payload);
    }
    Ok(())
}

#[tauri::command]
async fn hide_live_card(app: AppHandle) {
    if let Some(win) = app.get_webview_window("card") {
        let _ = win.hide();
    }
}

#[tauri::command]
async fn set_live_card_pinned(app: AppHandle, pinned: bool) {
    if let Some(win) = app.get_webview_window("card") {
        let _ = win.set_always_on_top(pinned);
    }
}

fn create_or_focus_note_inner(app: &AppHandle, note: &NoteWindowSpec) -> Result<(), String> {
    let label = format!("note-{}", note.id);
    if let Some(win) = app.get_webview_window(&label) {
        clean_win11_frameless(&win);
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(());
    }

    let url = format!("index.html#note?id={}", note.id);
    let w = note.width.max(200.0);
    let h = note.height.max(140.0);
    let x = if note.x > 0.0 { note.x } else { 72.0 };
    let y = if note.y > 0.0 { note.y } else { 120.0 };

    // Pure frameless borderless window (`resizable(false)` eliminates WS_THICKFRAME
    // and classic titlebar artifacts; WYSIWYG 8-edge resize is handled right on the visible edge!)
    let win = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
        .title(format!("便签 · {}", note.title))
        .inner_size(w, h)
        .position(x, y)
        .decorations(false)
        .transparent(true)
        .always_on_top(note.always_on_top)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .build()
        .map_err(|e| e.to_string())?;

    clean_win11_frameless(&win);
    diag_log(&format!("note window opened: {}", label));
    Ok(())
}

#[tauri::command]
async fn open_note_window(app: AppHandle, note: NoteWindowSpec) -> Result<(), String> {
    create_or_focus_note_inner(&app, &note)
}

#[tauri::command]
async fn close_note_window(app: AppHandle, id: String) {
    let label = format!("note-{}", id);
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.destroy();
        diag_log(&format!("note window closed: {}", label));
    }
}

#[tauri::command]
async fn set_note_always_on_top(app: AppHandle, id: String, always_on_top: bool) {
    let label = format!("note-{}", id);
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.set_always_on_top(always_on_top);
    }
}

fn show_or_create_workbench_inner(app: &AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("workbench") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        diag_log("workbench focused");
        return Ok(());
    }

    let win = WebviewWindowBuilder::new(
        app,
        "workbench",
        WebviewUrl::App("index.html#workbench".into()),
    )
    .title("小葫芦工作台")
    .inner_size(1060.0, 700.0)
    .min_inner_size(840.0, 560.0)
    .center()
    .decorations(true)
    .resizable(true)
    .build()
    .map_err(|e| e.to_string())?;

    let win_clone = win.clone();
    win.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = win_clone.hide();
        }
    });

    diag_log("workbench created & shown");
    Ok(())
}

#[tauri::command]
async fn open_workbench(app: AppHandle) -> Result<(), String> {
    show_or_create_workbench_inner(&app)
}

const MAX_RESTORE_VISIBLE_NOTES: usize = 20;

fn restore_visible_notes(app: &AppHandle) {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_default();
    if home.is_empty() {
        return;
    }
    let path = PathBuf::from(home).join(".xiaohulu").join("notes.json");
    let raw = match std::fs::read_to_string(path) {
        Ok(s) => s,
        Err(_) => return,
    };
    #[derive(Deserialize)]
    struct NotesFile {
        notes: Vec<NoteWindowSpec>,
    }
    if let Ok(parsed) = serde_json::from_str::<NotesFile>(&raw) {
        let visible_notes: Vec<NoteWindowSpec> =
            parsed.notes.into_iter().filter(|n| n.visible).collect();
        let visible_count = visible_notes.len();
        let restoring_count = visible_count.min(MAX_RESTORE_VISIBLE_NOTES);
        diag_log(&format!(
            "restore_visible_notes: visible_count={}, restoring={}",
            visible_count, restoring_count
        ));
        for note in visible_notes.into_iter().take(MAX_RESTORE_VISIBLE_NOTES) {
            let _ = create_or_focus_note_inner(app, &note);
        }
    }
}

fn main() {
    let child = ensure_kernel_running();
    let initial_anchor = load_island_anchor();

    let app = tauri::Builder::default()
        .manage(KernelChild(Mutex::new(child)))
        .manage(LatestCard(Mutex::new(None)))
        .manage(IslandExpanded(AtomicBool::new(false)))
        .manage(IslandAnchor(Mutex::new(initial_anchor)))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        toggle_island(app);
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            set_island_mode,
            set_island_expanded,
            hide_island,
            save_island_position,
            set_window_bounds,
            read_clipboard_text,
            get_latest_live_card,
            show_live_card,
            update_live_card,
            hide_live_card,
            set_live_card_pinned,
            open_note_window,
            close_note_window,
            set_note_always_on_top,
            open_workbench,
        ])
        .setup(|app| {
            diag_log("=== xiaohulu v2 setup start ===");
            let handle = app.handle();
            apply_island_mode(handle, "compact", None);

            let shortcut = Shortcut::new(Some(Modifiers::ALT), Code::KeyQ);
            match app.global_shortcut().register(shortcut) {
                Ok(_) => diag_log("hotkey Alt+Q registered OK"),
                Err(e) => diag_log(&format!("hotkey Alt+Q register error: {}", e)),
            }

            let item_ask = MenuItem::with_id(app, "ask", "唤起灵动岛 (Alt+Q)", true, None::<&str>)?;
            let item_wb = MenuItem::with_id(app, "workbench", "打开工作台", true, None::<&str>)?;
            let item_quit = MenuItem::with_id(app, "quit", "退出小葫芦", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&item_ask, &item_wb, &item_quit])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("小葫芦 2.0 · Alt+Q 唤起灵动岛");
            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }

            tray_builder
                .on_menu_event(|app, ev| match ev.id().as_ref() {
                    "ask" => {
                        toggle_island(app);
                    }
                    "workbench" => {
                        let app_clone = app.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = show_or_create_workbench_inner(&app_clone);
                        });
                    }
                    "quit" => {
                        if let Some(state) = app.try_state::<KernelChild>() {
                            if let Ok(mut guard) = state.0.lock() {
                                if let Some(mut c) = guard.take() {
                                    let _ = c.kill();
                                }
                            }
                        }
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, ev| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = ev
                    {
                        let app_clone = tray.app_handle().clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = show_or_create_workbench_inner(&app_clone);
                        });
                    }
                })
                .build(app)?;
            diag_log("tray built OK");

            let is_selftest = std::env::args().any(|a| a == "--selftest");
            let is_shot = std::env::args().any(|a| a == "--shot");
            if is_selftest || is_shot {
                let h = handle.clone();
                tauri::async_runtime::spawn(async move {
                    std::thread::sleep(Duration::from_millis(900));
                    let test_note = NoteWindowSpec {
                        id: "selftest".into(),
                        title: "视觉验收便签".into(),
                        x: 120.0,
                        y: 120.0,
                        width: 280.0,
                        height: 220.0,
                        always_on_top: true,
                        visible: true,
                    };
                    let n_res = create_or_focus_note_inner(&h, &test_note);
                    diag_log(&format!("SELFTEST open_note={:?}", n_res));

                    if is_shot {
                        // Hold open briefly so external Win32 PrintWindow screenshot tool can capture real pixels
                        diag_log("SHOT_READY");
                        std::thread::sleep(Duration::from_secs(6));
                        h.exit(0);
                        return;
                    }

                    let h1 = h.clone();
                    let _ = h.run_on_main_thread(move || apply_island_mode(&h1, "expanded", Some(true)));
                    std::thread::sleep(Duration::from_millis(250));
                    if let Some(w) = h.get_webview_window("island") {
                        diag_log(&format!("SELFTEST island_expanded size={:?}", w.inner_size()));
                    }
                    let h_st = h.clone();
                    let _ = h.run_on_main_thread(move || apply_island_mode(&h_st, "status", None));
                    std::thread::sleep(Duration::from_millis(200));
                    if let Some(w) = h.get_webview_window("island") {
                        diag_log(&format!("SELFTEST island_status size={:?}", w.inner_size()));
                    }
                    let wb_res = show_or_create_workbench_inner(&h);
                    diag_log(&format!("SELFTEST open_workbench={:?}", wb_res));
                    std::thread::sleep(Duration::from_millis(200));
                    if let Some(nw) = h.get_webview_window("note-selftest") {
                        let c_res = nw.destroy();
                        diag_log(&format!("SELFTEST close_note={:?}", c_res));
                    }
                    let h2 = h.clone();
                    let _ = h.run_on_main_thread(move || apply_island_mode(&h2, "compact", Some(false)));
                    std::thread::sleep(Duration::from_millis(200));
                    diag_log("SELFTEST_COMPLETE");
                    h.exit(0);
                });
            } else {
                let handle_clone = handle.clone();
                tauri::async_runtime::spawn(async move {
                    std::thread::sleep(Duration::from_millis(800));
                    restore_visible_notes(&handle_clone);
                    diag_log("restore_visible_notes done");
                });
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building xiaohulu tauri application");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<KernelChild>() {
                if let Ok(mut guard) = state.0.lock() {
                    if let Some(mut c) = guard.take() {
                        let _ = c.kill();
                    }
                }
            }
        }
    });
}
