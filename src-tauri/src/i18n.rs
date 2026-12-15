//! Backend-side strings (tray menu, window titles, native toasts) in the 14 UI languages. Everything
//! else is localized in the webviews (`src/i18n/translations.ts`); keep the two in sync when wording
//! changes. The table is `[[&str; TEXTS]; LANGS]`: a missing translation does not compile.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    Fr,
    En,
    Es,
    De,
    Tr,
    Ar,
    Ja,
    Pt,
    It,
    Ru,
    Ko,
    Zh,
    Nl,
    Fa,
}

/// Settings codes (`Settings.language`), same order as `Lang`.
const CODES: [&str; 14] = ["fr", "en", "es", "de", "tr", "ar", "ja", "pt", "it", "ru", "ko", "zh", "nl", "fa"];
const LANGS: [Lang; 14] = [Lang::Fr, Lang::En, Lang::Es, Lang::De, Lang::Tr, Lang::Ar, Lang::Ja, Lang::Pt, Lang::It, Lang::Ru, Lang::Ko, Lang::Zh, Lang::Nl, Lang::Fa];

impl Lang {
    /// Case-insensitive like the UI's `normalizeLang`; French for anything unknown.
    pub fn parse(code: &str) -> Lang {
        CODES.iter().position(|c| c.eq_ignore_ascii_case(code)).map_or(Lang::Fr, |i| LANGS[i])
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Text {
    TraySettings,
    TrayAddWidgets,
    TrayRestore,
    TrayRestoreQuit,
    PickerTitle,
    SettingsTitle,
    ToastTaskbarRestored,
    ToastTaskbarRestoredSub,
}

/// One row per `Lang`, one column per `Text`, in declaration order.
const TABLE: [[&str; 8]; 14] = [
    // fr
    [
        "Paramètres…",
        "Ajouter des widgets…",
        "Restaurer la barre des tâches",
        "Restaurer la barre des tâches et quitter",
        "Ajouter des widgets",
        "Paramètres Orbit",
        "Barre des tâches Windows restaurée",
        "Ctrl + Alt + Maj + R · Orbit reste ouvert",
    ],
    // en
    [
        "Settings…",
        "Add Widgets…",
        "Restore Windows Taskbar",
        "Restore Windows Taskbar & Quit",
        "Add Widgets",
        "Orbit Settings",
        "Windows taskbar restored",
        "Ctrl + Alt + Shift + R · Orbit keeps running",
    ],
    // es
    [
        "Configuración…",
        "Añadir widgets…",
        "Restaurar la barra de tareas",
        "Restaurar la barra de tareas y salir",
        "Añadir widgets",
        "Configuración de Orbit",
        "Barra de tareas de Windows restaurada",
        "Ctrl + Alt + Mayús + R · Orbit sigue abierto",
    ],
    // de
    [
        "Einstellungen…",
        "Widgets hinzufügen…",
        "Taskleiste wiederherstellen",
        "Taskleiste wiederherstellen und beenden",
        "Widgets hinzufügen",
        "Orbit-Einstellungen",
        "Windows-Taskleiste wiederhergestellt",
        "Strg + Alt + Umschalt + R · Orbit läuft weiter",
    ],
    // tr
    [
        "Ayarlar…",
        "Widget ekle…",
        "Görev çubuğunu geri yükle",
        "Görev çubuğunu geri yükle ve çık",
        "Widget ekle",
        "Orbit Ayarları",
        "Windows görev çubuğu geri yüklendi",
        "Ctrl + Alt + Shift + R · Orbit çalışmaya devam ediyor",
    ],
    // ar
    [
        "الإعدادات…",
        "إضافة أدوات…",
        "استعادة شريط المهام",
        "استعادة شريط المهام والخروج",
        "إضافة أدوات",
        "إعدادات Orbit",
        "تمت استعادة شريط مهام Windows",
        "Ctrl + Alt + Shift + R · يبقى Orbit قيد التشغيل",
    ],
    // ja
    [
        "設定…",
        "ウィジェットを追加…",
        "タスクバーを元に戻す",
        "タスクバーを元に戻して終了",
        "ウィジェットを追加",
        "Orbit の設定",
        "Windows のタスクバーを元に戻しました",
        "Ctrl + Alt + Shift + R · Orbit は動作を続けます",
    ],
    // pt (Brasil)
    [
        "Configurações…",
        "Adicionar widgets…",
        "Restaurar a barra de tarefas",
        "Restaurar a barra de tarefas e sair",
        "Adicionar widgets",
        "Configurações do Orbit",
        "Barra de tarefas do Windows restaurada",
        "Ctrl + Alt + Shift + R · O Orbit continua aberto",
    ],
    // it
    [
        "Impostazioni…",
        "Aggiungi widget…",
        "Ripristina la barra delle applicazioni",
        "Ripristina la barra delle applicazioni ed esci",
        "Aggiungi widget",
        "Impostazioni di Orbit",
        "Barra delle applicazioni ripristinata",
        "Ctrl + Alt + Maiusc + R · Orbit resta aperto",
    ],
    // ru
    [
        "Параметры…",
        "Добавить виджеты…",
        "Восстановить панель задач",
        "Восстановить панель задач и выйти",
        "Добавить виджеты",
        "Параметры Orbit",
        "Панель задач Windows восстановлена",
        "Ctrl + Alt + Shift + R · Orbit продолжает работать",
    ],
    // ko
    [
        "설정…",
        "위젯 추가…",
        "작업 표시줄 복원",
        "작업 표시줄 복원 후 종료",
        "위젯 추가",
        "Orbit 설정",
        "Windows 작업 표시줄이 복원되었습니다",
        "Ctrl + Alt + Shift + R · Orbit는 계속 실행됩니다",
    ],
    // zh (简体)
    [
        "设置…",
        "添加小组件…",
        "还原任务栏",
        "还原任务栏并退出",
        "添加小组件",
        "Orbit 设置",
        "已还原 Windows 任务栏",
        "Ctrl + Alt + Shift + R · Orbit 仍在运行",
    ],
    // nl
    [
        "Instellingen…",
        "Widgets toevoegen…",
        "Taakbalk terugzetten",
        "Taakbalk terugzetten en afsluiten",
        "Widgets toevoegen",
        "Instellingen van Orbit",
        "Windows-taakbalk teruggezet",
        "Ctrl + Alt + Shift + R · Orbit blijft actief",
    ],
    // fa
    [
        "تنظیمات…",
        "افزودن ابزارک‌ها…",
        "بازیابی نوار وظیفه ویندوز",
        "بازیابی نوار وظیفه ویندوز و خروج",
        "افزودن ابزارک‌ها",
        "تنظیمات Orbit",
        "نوار وظیفه ویندوز بازیابی شد",
        "Ctrl + Alt + Shift + R · Orbit باز می‌ماند",
    ],
];

pub fn tr(lang: Lang, text: Text) -> &'static str {
    TABLE[lang as usize][text as usize]
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEXTS: [Text; 8] = [
        Text::TraySettings,
        Text::TrayAddWidgets,
        Text::TrayRestore,
        Text::TrayRestoreQuit,
        Text::PickerTitle,
        Text::SettingsTitle,
        Text::ToastTaskbarRestored,
        Text::ToastTaskbarRestoredSub,
    ];

    #[test]
    fn every_ui_language_parses_and_french_is_the_default() {
        for (i, code) in CODES.iter().enumerate() {
            assert_eq!(Lang::parse(code), LANGS[i]);
            assert_eq!(LANGS[i] as usize, i, "LANGS out of order at {code}");
        }
        assert_eq!(Lang::parse("EN"), Lang::En);
        assert_eq!(Lang::parse("de"), Lang::De);
        assert_eq!(Lang::parse(""), Lang::Fr);
        assert_eq!(Lang::parse("xx"), Lang::Fr);
    }

    #[test]
    fn every_language_has_every_string() {
        for lang in LANGS {
            for text in TEXTS {
                assert!(!tr(lang, text).trim().is_empty(), "{lang:?} {text:?} is empty");
            }
            // The hotkey hint keeps the shortcut; Orbit stays a brand name everywhere.
            assert!(tr(lang, Text::ToastTaskbarRestoredSub).contains("R ·"));
            assert!(tr(lang, Text::SettingsTitle).contains("Orbit"));
        }
    }

    /// `"key": "value"` pairs of one TS object literal starting at `start` and ending at the first
    /// line that is just `}` / `};` (values keep their TS escapes; only keys and `{placeholders}` matter).
    fn pairs(src: &str, start: &str) -> Vec<(String, String)> {
        let from = src.find(start).unwrap_or_else(|| panic!("{start} not found")) + start.len();
        let body = &src[from..from + src[from..].find("\n}").expect("object end")];
        let mut strings = Vec::new(); // (literal, followed by ':')
        let mut chars = body.char_indices().peekable();
        while let Some((i, c)) = chars.next() {
            if c != '"' {
                continue;
            }
            let mut end = i + 1;
            while let Some((j, c)) = chars.next() {
                end = j;
                if c == '\\' {
                    chars.next();
                } else if c == '"' {
                    break;
                }
            }
            let colon = body[end + 1..].trim_start().starts_with(':');
            strings.push((body[i + 1..end].to_string(), colon));
        }
        let mut out = Vec::new();
        let mut it = strings.into_iter();
        while let Some((s, colon)) = it.next() {
            if colon {
                out.push((s, it.next().expect("value").0));
            }
        }
        out
    }

    fn placeholders(v: &str) -> Vec<&str> {
        let mut out: Vec<&str> = v
            .match_indices('{')
            .filter_map(|(i, _)| {
                let rest = &v[i + 1..];
                let end = rest.find('}')?;
                let name = &rest[..end];
                (!name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')).then_some(name)
            })
            .collect();
        out.sort_unstable();
        out
    }

    #[test]
    fn every_ui_language_has_every_key_with_the_same_placeholders() {
        let base = include_str!("../../src/i18n/translations.ts");
        let en = pairs(base, "const en = {");
        assert!(en.len() > 800, "only {} English keys parsed", en.len());
        let locales = [
            ("fr", pairs(base, "const fr: Dictionary = {")),
            ("es", pairs(include_str!("../../src/i18n/locales/es.ts"), "= {")),
            ("de", pairs(include_str!("../../src/i18n/locales/de.ts"), "= {")),
            ("tr", pairs(include_str!("../../src/i18n/locales/tr.ts"), "= {")),
            ("ar", pairs(include_str!("../../src/i18n/locales/ar.ts"), "= {")),
            ("ja", pairs(include_str!("../../src/i18n/locales/ja.ts"), "= {")),
            ("pt", pairs(include_str!("../../src/i18n/locales/pt.ts"), "= {")),
            ("it", pairs(include_str!("../../src/i18n/locales/it.ts"), "= {")),
            ("ru", pairs(include_str!("../../src/i18n/locales/ru.ts"), "= {")),
            ("ko", pairs(include_str!("../../src/i18n/locales/ko.ts"), "= {")),
            ("zh", pairs(include_str!("../../src/i18n/locales/zh.ts"), "= {")),
            ("nl", pairs(include_str!("../../src/i18n/locales/nl.ts"), "= {")),
            ("fa", pairs(include_str!("../../src/i18n/locales/fa.ts"), "= {")),
        ];
        assert_eq!(locales.len() + 1, CODES.len(), "a UI language has no dictionary here");
        let en_map: std::collections::HashMap<_, _> = en.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
        for (lang, dict) in &locales {
            let mut seen = std::collections::HashSet::new();
            for (k, v) in dict {
                assert!(seen.insert(k.as_str()), "{lang}: duplicate key {k}");
                let en_v = en_map.get(k.as_str()).unwrap_or_else(|| panic!("{lang}: unknown key {k}"));
                assert!(!v.trim().is_empty(), "{lang}: {k} is empty");
                assert_eq!(placeholders(v), placeholders(en_v), "{lang}: {k} placeholders differ");
            }
            let missing: Vec<_> = en.iter().map(|(k, _)| k.as_str()).filter(|k| !seen.contains(k)).collect();
            assert!(missing.is_empty(), "{lang}: missing {missing:?}");
        }
        assert_eq!(placeholders("Hi {name}, {n} × {w}"), ["n", "name", "w"]);
    }

    #[test]
    fn tray_strings_switch_with_the_language() {
        assert_eq!(tr(Lang::Fr, Text::TrayRestoreQuit), "Restaurer la barre des tâches et quitter");
        assert_eq!(tr(Lang::En, Text::TrayRestoreQuit), "Restore Windows Taskbar & Quit");
        assert_eq!(tr(Lang::De, Text::TraySettings), "Einstellungen…");
        assert_ne!(tr(Lang::Fr, Text::TraySettings), tr(Lang::En, Text::TraySettings));
    }
}
