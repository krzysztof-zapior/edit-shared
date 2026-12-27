//! Font families installed in the system (Windows registry, fontconfig elsewhere), for the title font pickers.

use std::sync::OnceLock;

/// Family name of a registry font entry: "Arial Bold Italic (TrueType)" → "Arial".
/// Weights with their own legacy family (Black, Light, Semibold…) are kept, as browsers accept them.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn families_of(entry: &str) -> Vec<String> {
    let name = entry.split(" (").next().unwrap_or(entry);
    name.split(" & ")
        .filter_map(|f| {
            let mut words: Vec<&str> = f.split_whitespace().collect();
            while words.len() > 1 && matches!(words[words.len() - 1], "Bold" | "Italic" | "Oblique" | "Regular") {
                words.pop();
            }
            let mut fam = words.join(" ");
            // PostScript-style names: "Rubik-Bold" → "Rubik".
            if let Some((base, style)) = fam.split_once('-') {
                if matches!(style, "Bold" | "Italic" | "BoldItalic" | "Regular" | "Light" | "Medium" | "SemiBold" | "Black" | "Thin") {
                    fam = base.to_string();
                }
            }
            (!fam.is_empty() && !fam.contains('\u{fffd}')).then_some(fam)
        })
        .collect()
}

#[cfg(windows)]
fn read() -> Vec<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mut out = std::collections::BTreeSet::new();
    for root in ["HKLM", "HKCU"] {
        let Ok(o) = std::process::Command::new("reg")
            .args(["query", &format!(r"{root}\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts")])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        else {
            continue;
        };
        for line in String::from_utf8_lossy(&o.stdout).lines() {
            // "    Arial Bold (TrueType)    REG_SZ    arialbd.ttf"
            if let Some((name, _)) = line.trim_start().split_once("    REG_") {
                out.extend(families_of(name.trim()));
            }
        }
    }
    out.into_iter().collect()
}

/// Family names from `fc-list : family` output: one font per line, as a comma-separated list of
/// its names ("Noto Sans CJK JP,Noto Sans CJK JP Bold") with literal '-' and ',' backslash-escaped.
/// The first name is the canonical family.
#[cfg_attr(windows, allow(dead_code))]
pub fn families_of_fc_list(output: &str) -> Vec<String> {
    let mut out = std::collections::BTreeSet::new();
    for line in output.lines() {
        // Split on the first unescaped comma.
        let mut family = String::new();
        let mut chars = line.trim().chars();
        while let Some(c) = chars.next() {
            match c {
                '\\' => family.extend(chars.next()),
                ',' => break,
                _ => family.push(c),
            }
        }
        let family = family.trim();
        if !family.is_empty() && !family.contains('\u{fffd}') {
            out.insert(family.to_string());
        }
    }
    out.into_iter().collect()
}

/// Linux and other fontconfig systems. Where `fc-list` is missing the pickers just offer no system fonts.
#[cfg(not(windows))]
fn read() -> Vec<String> {
    match std::process::Command::new("fc-list").args([":", "family"]).output() {
        Ok(o) if o.status.success() => families_of_fc_list(&String::from_utf8_lossy(&o.stdout)),
        _ => Vec::new(),
    }
}

/// Sorted family names; read once per run.
#[tauri::command]
pub fn system_fonts() -> Vec<String> {
    static FONTS: OnceLock<Vec<String>> = OnceLock::new();
    FONTS.get_or_init(read).clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn family_names() {
        assert_eq!(families_of("Arial Bold Italic (TrueType)"), ["Arial"]);
        assert_eq!(families_of("Segoe UI Black (TrueType)"), ["Segoe UI Black"]);
        assert_eq!(families_of("Cambria & Cambria Math (TrueType)"), ["Cambria", "Cambria Math"]);
        assert_eq!(families_of("Bold"), ["Bold"]);
        assert_eq!(families_of("Rubik-Regular (TrueType)"), ["Rubik"]);
    }

    #[test]
    fn fc_list_families() {
        let out = "DejaVu Sans\nNoto Sans CJK JP,Noto Sans CJK JP Bold\nMathJax_Vector\\-Bold\nDejaVu Sans\n\n";
        assert_eq!(families_of_fc_list(out), ["DejaVu Sans", "MathJax_Vector-Bold", "Noto Sans CJK JP"]);
    }
}
