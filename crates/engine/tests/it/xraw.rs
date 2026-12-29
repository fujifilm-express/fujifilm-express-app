use crate::support::*;
use fuji_engine::{recipe, xraw};
use serde_json::json;

#[test]
fn xraw_profile_changes_only_the_recipe() {
    let r = recipe::build(&settings()).unwrap();
    let tags = xraw::values(&r)
        .unwrap()
        .0
        .iter()
        .map(|(t, _)| format!("<{t}>x</{t}>\r\n"))
        .collect::<String>()
        .replace("<ColorChromeBlue>x</ColorChromeBlue>", "<ColorChromeBlue/>");
    let base = format!(
        "\u{feff}<ConversionProfile><PropertyGroup device=\"X-T4\" label=\"p\">\r\n<SerialNumber>ABC</SerialNumber><IOPCode>FF</IOPCode><SourceFileName>D.RAF</SourceFileName>{tags}<HDR/></PropertyGroup></ConversionProfile>"
    );
    let (xml, _) = xraw::build(&base, "Mar & \"sol\" $1", &r).unwrap();
    for want in [
        "label=\"Mar &amp; &quot;sol&quot; $1\"",
        "<SerialNumber>ABC</SerialNumber>",
        "<FilmSimulation>Classic</FilmSimulation>",
        "<WBColorTemp>5200K</WBColorTemp>",
        "<HighlightTone>-1.5</HighlightTone>",
        "<ColorChromeBlue>OFF</ColorChromeBlue>",
        "<DynamicRange>400</DynamicRange>",
        "<SourceFileName/>",
    ] {
        assert!(xml.contains(want), "{want}");
    }
    assert!(!xml.contains(">x<"));
    let mut p = settings();
    p["dynamicRange"] = json!("Prioridad Auto");
    assert!(xraw::values(&recipe::build(&p).unwrap()).is_err());
}
