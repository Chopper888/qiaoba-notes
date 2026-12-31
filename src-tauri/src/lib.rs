use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use chrono::Local;

use std::io::Write;
use std::path::Path;
use std::sync::{Mutex, atomic::AtomicBool};
use tempfile::NamedTempFile;

static NOTE_IO: Mutex<()> = Mutex::new(());
static UPDATING: AtomicBool = AtomicBool::new(false);

fn store_note(path: &Path, content: &str, new_file: bool) -> std::io::Result<()> {
    // 同一目录内写完、同步、校验，再一次性替换。失败时原件仍在。
    let dir = path.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    fs::create_dir_all(dir)?;
    let mut temp = NamedTempFile::new_in(dir)?;
    temp.write_all(content.as_bytes())?;
    temp.as_file().sync_all()?;
    if fs::read(temp.path())? != content.as_bytes() {
        return Err(std::io::Error::other("便笺写入校验失败"));
    }
    if new_file {
        temp.persist_noclobber(path).map_err(|e| e.error)?;
    } else {
        temp.persist(path).map_err(|e| e.error)?;
    }
    Ok(())
}

fn read_existing(path: &Path) -> Result<(NoteMeta, String), String> {
    let raw = fs::read_to_string(path).map_err(|e| format!("原便笺无法读取，已停止保存。{e}"))?;
    Ok(parse_file(&raw))
}

static NOTE_ID_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize, Deserialize, Clone, Debug)]
struct NoteMeta {
    title: String,
    created: String,
    modified: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    floating: bool,
    progress_mode: bool,
}

impl Default for NoteMeta {
    fn default() -> Self {
        Self {
            title: String::new(),
            created: String::new(),
            modified: String::new(),
            x: 200.0,
            y: 200.0,
            width: 320.0,
            height: 420.0,
            floating: false,
            progress_mode: false,
        }
    }
}

#[derive(Serialize)]
struct NoteListItem {
    id: String,
    title: String,
    modified: String,
    preview: String,
    pinned: bool,
    pin_time: String,
    error: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    candidate: Option<String>,
}

fn notes_dir() -> PathBuf {
    #[cfg(debug_assertions)]
    return dirs::data_local_dir().expect("需要本地应用数据目录")
        .join("QiaobaNotes-DEV3").join("StickyNotesData");

    #[cfg(not(debug_assertions))]
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("StickyNotesData")
}

fn pins_path() -> PathBuf {
    notes_dir().join("_pins.json")
}

fn pin_order_path() -> PathBuf {
    notes_dir().join("_pin_order.json")
}

fn load_pins() -> HashMap<String, String> {
    fs::read_to_string(pins_path())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_pins(pins: &HashMap<String, String>) {
    if let Ok(json) = serde_json::to_string_pretty(pins) {
        fs::write(pins_path(), json).ok();
    }
}

fn load_pin_order() -> Vec<String> {
    fs::read_to_string(pin_order_path())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_pin_order(order: &[String]) {
    if let Ok(json) = serde_json::to_string_pretty(order) {
        fs::write(pin_order_path(), json).ok();
    }
}

// 以 _pins.json 为准则，纠正 _pin_order.json 的不一致：
// - order 中多余的 id（不在 pins 里）剔除
// - pins 里有但 order 缺失的 id 追加到末尾（按置顶时间倒序）
fn reconcile_pins() {
    let pins = load_pins();
    let order = load_pin_order();
    let mut cleaned: Vec<String> = order
        .iter()
        .filter(|id| pins.contains_key(*id))
        .cloned()
        .collect();
    let mut changed = cleaned.len() != order.len();
    let mut missing: Vec<String> = pins
        .keys()
        .filter(|id| !cleaned.iter().any(|o| o == *id))
        .cloned()
        .collect();
    if !missing.is_empty() {
        missing.sort_by(|a, b| {
            let ta = pins.get(a).cloned().unwrap_or_default();
            let tb = pins.get(b).cloned().unwrap_or_default();
            tb.cmp(&ta)
        });
        cleaned.extend(missing);
        changed = true;
    }
    if changed {
        save_pin_order(&cleaned);
    }
}

fn note_path(id: &str) -> PathBuf {
    notes_dir().join(format!("{}.md", id))
}

fn ensure_dir() {
    fs::create_dir_all(notes_dir()).ok();
}

// 预览和自动标题只展示便笺链接的文字，不暴露内部文件名。
fn display_line(line: &str) -> String {
    let mut text = strip_html(line);
    let mut offset = 0;
    while let Some(index) = text[offset..].find("](qbnote:") {
        let start = offset + index;
        offset = start + "](qbnote:".len();
        let Some(length) = text[offset..].find(')') else { break };
        if !text[offset..offset + length].chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
            continue;
        }
        if let Some(left) = text[..start].rfind('[') {
            text.replace_range(start..=offset + length, "");
            text.remove(left);
            offset = start - 1;
        }
    }
    text
}

fn fallback_title(body: &str) -> String {
    let first = body.lines().next().unwrap_or_default().trim_start_matches('#');
    let title = display_line(first).trim().to_string();
    if title.is_empty() { "无标题".to_string() } else { title }
}

fn note_title(title: &str, body: &str) -> String {
    match title.trim() {
        "" => fallback_title(body),
        name => name.to_string(),
    }
}

fn window_title(title: &str, body: &str) -> String {
    note_title(title, body).replace("\r\n", " ").replace(['\r', '\n'], " ")
}

fn note_preview(body: &str) -> String {
    body
        .lines()
        .map(|l| display_line(l.trim_start_matches(['#', '-', '*', ' '])))
        .filter(|l| !l.is_empty())
        .take(3)
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(100)
        .collect()
}

fn strip_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            // 仅当 '<' 后紧跟字母、'/' 或 '!' 时视为标签开头；否则是字面量（如 "a < b"、"<3"）
            '<' => {
                let looks_like_tag = match chars.peek() {
                    Some(&'/') | Some(&'!') => true,
                    Some(&ch) => ch.is_ascii_alphabetic(),
                    None => false,
                };
                if looks_like_tag {
                    // 吞掉直到下一个 '>'（含）；未闭合的标签吞到结尾
                    for c2 in chars.by_ref() {
                        if c2 == '>' {
                            break;
                        }
                    }
                } else {
                    out.push('<');
                }
            }
            // '>' 只可能作为标签结束符出现，标签内容已在上面循环内消费；
            // 走到这里说明 '>' 是字面量（如 "a > b"），原样保留
            '>' => out.push('>'),
            _ => out.push(c),
        }
    }
    out
}

fn parse_file(raw: &str) -> (NoteMeta, String) {
    // 起始分隔线兼容 \r\n 与 \n
    let Some(content) = raw
        .strip_prefix("---\r\n")
        .or_else(|| raw.strip_prefix("---\n"))
    else {
        return (NoteMeta::default(), raw.to_string());
    };

    // 逐行定位结束分隔线（单独一行的 ---），兼容 \r\n 与 \n
    let mut offset = 0usize;
    let mut fm_len: Option<usize> = None;
    let mut body_start: Option<usize> = None;
    for line in content.split_inclusive('\n') {
        let core = line.strip_suffix('\n').unwrap_or(line);
        let core = core.strip_suffix('\r').unwrap_or(core);
        if core == "---" {
            fm_len = Some(offset);
            body_start = Some(offset + line.len());
            break;
        }
        offset += line.len();
    }

    let (Some(fm_len), Some(body_start)) = (fm_len, body_start) else {
        return (NoteMeta::default(), raw.to_string());
    };

    let fm = &content[..fm_len];
    let body = &content[body_start..];
    let mut meta = NoteMeta::default();
    for line in fm.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        // 只在第一个冒号处切分，值中允许出现冒号
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim();
            let val = v.trim();
            match key {
                "title" => meta.title = val.to_string(),
                "created" => meta.created = val.to_string(),
                "modified" => meta.modified = val.to_string(),
                "x" => meta.x = val.parse().unwrap_or(200.0),
                "y" => meta.y = val.parse().unwrap_or(200.0),
                "width" => meta.width = val.parse().unwrap_or(320.0),
                "height" => meta.height = val.parse().unwrap_or(420.0),
                "floating" => meta.floating = val == "true",
                "progress_mode" => meta.progress_mode = val == "true",
                // 向后兼容：旧版本用 pinned 表示"便签窗口悬浮置顶"
                "pinned" => meta.floating = val == "true",
                _ => {}
            }
        }
    }
    if meta.width < 200.0 { meta.width = 320.0; }
    if meta.height < 150.0 { meta.height = 420.0; }
    (meta, body.to_string())
}

fn format_file(meta: &NoteMeta, body: &str) -> String {
    let mode = if meta.progress_mode { "progress_mode: true\n" } else { "" };
    format!(
        "---\ntitle: {}\ncreated: {}\nmodified: {}\nx: {}\ny: {}\nwidth: {}\nheight: {}\nfloating: {}\n{mode}---\n{}",
        meta.title,
        meta.created,
        meta.modified,
        meta.x,
        meta.y,
        meta.width,
        meta.height,
        meta.floating,
        body
    )
}

fn write_file(id: &str, meta: &NoteMeta, body: &str, new_file: bool) -> Result<(), String> {
    ensure_dir();
    let content = format_file(meta, body);
    store_note(&note_path(id), &content, new_file).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_notes(references_for: Option<String>) -> Vec<NoteListItem> {
    // 只把可能包含该链接的正文交给 Markdown 解析器，排除示例代码等误匹配。
    let needle = references_for.map(|id| format!("qbnote:{id}"));
    ensure_dir();
    if needle.is_none() { reconcile_pins(); }
    let pins = load_pins();
    let mut items: Vec<NoteListItem> = fs::read_dir(notes_dir())
        .ok()
        .into_iter()
        .flatten()
        .filter_map(|e| e.ok())
        .filter(|e| e.path().extension().map(|x| x == "md").unwrap_or(false))
        .filter_map(|e| {
            let path = e.path();
            let id = path.file_stem()?.to_str()?.to_string();
            let raw = match fs::read_to_string(&path) {
                Ok(r) => r,
                Err(_) => {
                    // 单个文件读取失败（编码异常/损坏）：保留占位项，不静默消失
                    return Some(NoteListItem {
                        id,
                        title: String::new(),
                        modified: String::new(),
                        preview: String::new(),
                        pinned: false,
                        pin_time: String::new(),
                        error: true,
                        candidate: None,
                    });
                }
            };
            let (meta, body) = parse_file(&raw);
            let title = note_title(&meta.title, &body);
            let preview = note_preview(&body);
            let pin_time = pins.get(&id).cloned().unwrap_or_default();
            let is_pinned = !pin_time.is_empty();
            Some(NoteListItem {
                id,
                title,
                modified: meta.modified.clone(),
                preview,
                pinned: is_pinned,
                pin_time,
                error: false,
                candidate: needle.as_ref().filter(|key| body.contains(key.as_str())).map(|_| body),
            })
        })
        .collect();
    // 置顶的排前面；置顶内优先按手动顺序，无手动顺序则按置顶时间倒序；未置顶按修改时间倒序
    let order = load_pin_order();
    items.sort_by(|a, b| {
        match (a.pinned, b.pinned) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            (true, true) => {
                if order.is_empty() {
                    b.pin_time.cmp(&a.pin_time)
                } else {
                    let pos_a = order.iter().position(|x| x == &a.id).unwrap_or(usize::MAX);
                    let pos_b = order.iter().position(|x| x == &b.id).unwrap_or(usize::MAX);
                    pos_a.cmp(&pos_b)
                }
            },
            (false, false) => b.modified.cmp(&a.modified),
        }
    });
    items
}

#[tauri::command]
fn toggle_pin(id: String) -> Result<bool, String> {
    ensure_dir();
    let mut pins = load_pins();
    let mut order = load_pin_order();
    if pins.contains_key(&id) {
        pins.remove(&id);
        order.retain(|x| x != &id);
        save_pins(&pins);
        save_pin_order(&order);
        Ok(false)
    } else {
        let now = Local::now().format("%Y-%m-%d %H:%M:%S%.3f").to_string();
        pins.insert(id.clone(), now);
        order.insert(0, id); // 新置顶的插入最前面
        save_pins(&pins);
        save_pin_order(&order);
        Ok(true)
    }
}

#[tauri::command]
fn reorder_pins(ids: Vec<String>) -> Result<(), String> {
    save_pin_order(&ids);
    Ok(())
}

#[tauri::command]
fn read_note(id: String) -> Result<serde_json::Value, String> {
    let raw = fs::read_to_string(note_path(&id)).map_err(|e| e.to_string())?;
    let (meta, body) = parse_file(&raw);
    Ok(serde_json::json!({ "meta": meta, "content": body }))
}

// 窗口状态和总览模式不参与编辑时间判定。
fn prepare_save(old: NoteMeta, body: &str, mut next: NoteMeta, content: &str, now: String) -> NoteMeta {
    let edited = content != body || (!next.title.is_empty() && next.title != old.title);
    if !edited {
        next.title = old.title;
    } else if next.title.is_empty() {
        next.title = content
            .lines()
            .map(display_line)
            .find(|l| !l.trim().is_empty())
            .unwrap_or_default()
            .trim_start_matches(['#', ' '])
            .trim()
            .to_string();
    }
    next.created = if old.created.is_empty() { now.clone() } else { old.created };
    next.modified = if edited { now } else { old.modified };
    next
}

#[tauri::command]
fn save_note(
    app: AppHandle,
    id: String,
    title: String,
    content: String,
    original: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    floating: bool,
    progress_mode: bool,
) -> Result<(), String> {
    let now = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
    let _lock = NOTE_IO.lock().map_err(|_| "保存锁不可用")?;
    let (old, body) = read_existing(&note_path(&id))?;
    if body != original {
        return Err("原便笺已被其他窗口修改，已保留当前编辑内容，请先复制留存。".into());
    }
    let links_changed = body != content && (body.contains("qbnote:") || content.contains("qbnote:"));
    let old_title = old.title.clone();
    let next = NoteMeta {
        title, x, y, width, height, floating, progress_mode, ..NoteMeta::default()
    };
    let meta = prepare_save(old, &body, next, &content, now);
    write_file(&id, &meta, &content, false)?;
    drop(_lock);
    if let Some(win) = app.get_webview_window(&format!("note-{id}")) {
        let _ = win.set_title(&window_title(&meta.title, &content));
    }
    if links_changed || old_title != meta.title {
        let _ = app.emit("note-links-changed", &id);
    }
    Ok(())
}

#[tauri::command]
fn create_note(app: AppHandle, title: Option<String>) -> Result<String, String> {
    let title = title.unwrap_or_default();
    if title.contains(['\r', '\n']) {
        return Err("标题不能换行".into());
    }
    let now = Local::now();
    let secs = now.format("%Y%m%d_%H%M%S").to_string();
    let nanos = now.timestamp_subsec_nanos();
    let seq = NOTE_ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    let id = format!("{}_{:09}_{}", secs, nanos, seq);
    let now_str = now.format("%Y-%m-%d %H:%M:%S").to_string();
    let meta = NoteMeta { title: title.trim().to_string(), created: now_str.clone(), modified: now_str, ..NoteMeta::default() };
    ensure_dir();
    write_file(&id, &meta, "", true)?;
    let _ = app.emit("note-links-changed", &id);
    Ok(id)
}

#[tauri::command]
fn delete_note(app: AppHandle, id: String) -> Result<(), String> {
    if app.get_webview_window(&format!("note-{id}")).is_some() {
        return Err("这条便笺仍在编辑中，请先关闭对应窗口，再删除。".into());
    }
    let _lock = NOTE_IO.lock().map_err(|_| "暂时不能删除")?;
    fs::remove_file(note_path(&id)).map_err(|e| e.to_string())?;
    let _ = app.emit("note-links-changed", &id);
    // 同步清理置顶记录，避免孤儿数据累积
    let mut pins = load_pins();
    if pins.remove(&id).is_some() {
        save_pins(&pins);
    }
    let mut order = load_pin_order();
    let before = order.len();
    order.retain(|x| x != &id);
    if order.len() != before {
        save_pin_order(&order);
    }
    Ok(())
}

#[tauri::command]
async fn open_note_window(app: AppHandle, id: String) -> Result<(), String> {
    if UPDATING.load(Ordering::SeqCst) {
        return Err("正在更新，请稍后再打开便笺".into());
    }
    if id.is_empty() || id.contains(['/', '\\', ':']) || id == "." || id == ".." {
        return Err("便笺标识无效".into());
    }
    let label = format!("note-{}", id);
    if let Some(win) = app.get_webview_window(&label) {
        if win.is_minimized().unwrap_or(false) {
            win.unminimize().map_err(|e| e.to_string())?;
        }
        win.show().map_err(|e| e.to_string())?;
        win.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }
    let (meta, body) = read_existing(&note_path(&id))?;

    WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("/".into()))
        .title(window_title(&meta.title, &body))
        .inner_size(meta.width.max(200.0), meta.height.max(150.0))
        .position(meta.x, meta.y)
        .decorations(false)
        .shadow(true)
        .always_on_top(meta.floating)
        .resizable(true)
        .min_inner_size(200.0, 150.0)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn set_always_on_top(window: tauri::WebviewWindow, value: bool) -> Result<(), String> {
    window.set_always_on_top(value).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_window_position(window: tauri::WebviewWindow) -> Result<serde_json::Value, String> {
    let pos = window.outer_position().map_err(|e| e.to_string())?;
    let size = window.inner_size().map_err(|e| e.to_string())?;
    let sf = window.scale_factor().unwrap_or(1.0);
    Ok(serde_json::json!({
        "x": pos.x as f64 / sf,
        "y": pos.y as f64 / sf,
        "width": size.width as f64 / sf,
        "height": size.height as f64 / sf,
    }))
}

#[tauri::command]
fn prepare_update(app: AppHandle, active: bool) -> Result<(), String> {
    UPDATING.store(active, Ordering::SeqCst);
    if active && app.webview_windows().keys().any(|k| k.starts_with("note-")) {
        UPDATING.store(false, Ordering::SeqCst);
        return Err("请先保存并关闭所有便笺窗口，再更新。".into());
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            list_notes,
            read_note,
            save_note,
            create_note,
            delete_note,
            open_note_window,
            set_always_on_top,
            get_window_position,
            prepare_update,
            toggle_pin,
            reorder_pins,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(debug_assertions)]
    fn dev_is_isolated() {
        assert!(notes_dir().ends_with("QiaobaNotes-DEV3/StickyNotesData"));
        assert_ne!(notes_dir(), dirs::home_dir().unwrap().join("StickyNotesData"));
    }

    #[test]
    fn atomic_save_never_clobbers_on_create() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.md");
        store_note(&path, "旧内容", true).unwrap();
        assert!(store_note(&path, "错误覆盖", true).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "旧内容");
        store_note(&path, "新内容", false).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "新内容");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn deleted_note_refuses_save() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("gone.md");
        assert!(read_existing(&path).is_err());
        assert!(!path.exists());
    }

    #[test]
    #[cfg(windows)]
    fn failed_replace_keeps_original() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.md");
        store_note(&path, "已保存", true).unwrap();
        let guard = fs::OpenOptions::new().read(true).share_mode(1).open(&path).unwrap();
        assert!(store_note(&path, "不应写入", false).is_err());
        drop(guard);
        assert_eq!(fs::read_to_string(&path).unwrap(), "已保存");
    }


    #[test]
    fn progress_mode_defaults_off_for_legacy_or_missing_headers() {
        for raw in ["---\ntitle: 旧便笺\n---\n正文", "progress_mode: true\n正文", "---\nprogress_mode: true\n"] {
            assert!(!parse_file(raw).0.progress_mode);
        }
    }

    #[test]
    fn progress_mode_only_accepts_true_with_lf_or_crlf() {
        for eol in ["\n", "\r\n"] {
            for value in ["true", "false", "", "TRUE", "1", "yes", "true:"] {
                let raw = format!("---{eol}progress_mode: {value}{eol}---{eol}正文");
                let (meta, body) = parse_file(&raw);
                assert_eq!(meta.progress_mode, value == "true");
                assert_eq!(body, "正文");
            }
        }
    }

    #[test]
    fn progress_mode_written_only_when_enabled() {
        let mut meta = NoteMeta::default();
        let plain = format_file(&meta, "正文");
        assert!(!plain.contains("progress_mode"));
        meta.progress_mode = true;
        let enabled = format_file(&meta, "正文");
        assert_eq!(enabled, plain.replace("floating: false\n", "floating: false\nprogress_mode: true\n"));
        let (mut saved, body) = parse_file(&enabled);
        assert!(saved.progress_mode);
        saved.progress_mode = false;
        assert_eq!(format_file(&saved, &body), plain);
    }

    #[test]
    fn mode_and_window_changes_preserve_modified_and_body_bytes() {
        let body = "\r\n#\r\n\r\n正文  \n\n---\n";
        let mut old = NoteMeta {
            title: "原题".into(), created: "创建".into(), modified: "原时间".into(),
            ..NoteMeta::default()
        };
        for enabled in [true, false] {
            let mut next = old.clone();
            next.progress_mode = enabled;
            if !enabled {
                next.x += 10.0;
                next.height += 20.0;
                next.floating = true;
            }
            let saved = prepare_save(old, body, next, body, "新时间".into());
            let (meta, reopened) = parse_file(&format_file(&saved, body));
            assert_eq!(meta.progress_mode, enabled);
            assert_eq!(meta.modified, "原时间");
            assert_eq!(meta.created, "创建");
            assert_eq!(reopened.as_bytes(), body.as_bytes());
            old = meta;
        }
    }

    #[test]
    fn mode_with_content_or_title_edit_updates_modified() {
        for (title, content) in [("原题", "新正文"), ("新题", "正文")] {
            let old = NoteMeta {
                title: "原题".into(), modified: "原时间".into(), ..NoteMeta::default()
            };
            let next = NoteMeta { title: title.into(), progress_mode: true, ..old.clone() };
            let saved = prepare_save(old, "正文", next, content, "新时间".into());
            assert_eq!(saved.modified, "新时间");
            assert_eq!(saved.title, title);
            assert!(saved.progress_mode);
        }
    }

    #[test]
    fn parse_file_reads_new_floating_field() {
        let raw = "---\ntitle: 测试\ncreated: 2026-01-01 00:00:00\nmodified: 2026-01-01 00:00:00\nx: 100\ny: 200\nwidth: 320\nheight: 420\nfloating: true\n---\n正文内容";
        let (meta, body) = parse_file(raw);
        assert!(meta.floating, "floating 字段应被读为 true");
        assert_eq!(meta.title, "测试");
        assert_eq!(meta.x, 100.0);
        assert_eq!(meta.y, 200.0);
        assert_eq!(body, "正文内容");
    }

    #[test]
    fn parse_file_falls_back_to_old_pinned_field() {
        let raw = "---\ntitle: 旧便签\npinned: true\n---\n正文";
        let (meta, body) = parse_file(raw);
        assert!(meta.floating, "旧 pinned 字段应被兼容读为 floating=true");
        assert_eq!(meta.title, "旧便签");
        assert_eq!(body, "正文");
    }

    #[test]
    fn parse_file_no_frontmatter_uses_defaults() {
        let raw = "没有任何 frontmatter 的正文";
        let (meta, body) = parse_file(raw);
        assert!(!meta.floating);
        assert_eq!(meta.title, "");
        assert_eq!(body, raw);
    }

    #[test]
    fn preview_cleans_remark() {
        let body = r#"- <span data-status="remark"><u>补充</u></span>
# 下一行"#;
        assert_eq!(note_preview(body), "补充 下一行");
    }

    #[test]
    fn fallback_title_cleans_remark() {
        assert_eq!(fallback_title(r#"# <span data-status="remark">看[甲](qbnote:01)</span>"#), "看甲");
        assert_eq!(fallback_title(r#"<span data-status="remark"></span>"#), "无标题");
    }

    fn assert_window_title(title: &str, body: &str, expected: &str) {
        assert_eq!(window_title(title, body), expected);
    }

    #[test]
    fn window_title_prefers_trimmed_name() {
        assert_window_title("  乔巴便笺-优化方案  ", "正文", "乔巴便笺-优化方案");
    }

    #[test]
    fn window_title_cleans_first_line() {
        let body = "# <span data-status=\"remark\">看[甲](qbnote:01)</span>\n第二行";
        assert_window_title("", body, "看甲");
    }

    #[test]
    fn window_title_ignores_whitespace_name() {
        assert_window_title(" \t ", "第一行\n第二行", "第一行");
    }

    #[test]
    fn window_title_for_empty_note() {
        assert_window_title("", "", "无标题");
        assert_window_title("  ", " \t ", "无标题");
    }

    #[test]
    fn window_title_replaces_line_breaks() {
        assert_window_title("\r甲\r\n乙\n丙\r丁\n", "", "甲 乙 丙 丁");
        assert_window_title("", "甲\r乙", "甲 乙");
    }

    #[test]
    fn display_only_reference_titles() {
        assert_eq!(display_line("看[甲](qbnote:01_2)和[乙](qbnote:B-2)"), "看甲和乙");
        assert_eq!(display_line("[网址](https://example.org)"), "[网址](https://example.org)");
    }

    #[test]
    fn strip_html_removes_tags() {
        assert_eq!(
            strip_html("<span data-status=\"todo\">待处理事项</span>"),
            "待处理事项"
        );
    }

    #[test]
    fn strip_html_passthrough_plain_text() {
        assert_eq!(strip_html("普通文本，无标签"), "普通文本，无标签");
    }

    #[test]
    fn strip_html_empty_input() {
        assert_eq!(strip_html(""), "");
    }

    #[test]
    fn strip_html_keeps_literal_angle_brackets() {
        assert_eq!(strip_html("a < b"), "a < b");
        assert_eq!(strip_html("a > b"), "a > b");
        assert_eq!(strip_html("1 < 2 > 1"), "1 < 2 > 1");
    }

    #[test]
    fn strip_html_keeps_heart_emoji() {
        assert_eq!(strip_html("我 <3 你"), "我 <3 你");
    }

    #[test]
    fn strip_html_keeps_trailing_open_bracket() {
        assert_eq!(strip_html("abc<"), "abc<");
    }

    #[test]
    fn strip_html_removes_nested_tags() {
        assert_eq!(strip_html("<p><b>加粗</b>正文</p>"), "加粗正文");
    }

    #[test]
    fn strip_html_unclosed_tag_swallows_rest() {
        // 未闭合标签：从 '<' 起无 '>'，剩余内容被吞（与旧实现语义一致，防御性测试锁定）
        assert_eq!(strip_html("<span 未闭合"), "");
    }
}
