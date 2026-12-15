"""Read the slide order, notes, timings and local references in a PPTX. No writes."""
import argparse
import posixpath
import re
import sys
from urllib.parse import unquote
from xml.etree import ElementTree as ET
from zipfile import ZipFile

TIME = re.compile(r"(\d+):([0-5]\d)\s*[-–—~至]\s*(\d+):([0-5]\d)")
CLICK = re.compile(r"【(?:单击|点击)\s*(\d+)")


def relationships(deck, part):
    folder, name = posixpath.split(part)
    relfile = posixpath.join(folder, "_rels", name + ".rels")
    if relfile not in deck.namelist():
        return {}
    result = {}
    for rel in ET.fromstring(deck.read(relfile)):
        target = rel.get("Target")
        external = rel.get("TargetMode") == "External"
        if not external:
            target = posixpath.normpath(posixpath.join(folder, unquote(target))).lstrip("/")
        result[rel.get("Id")] = (rel.get("Type").split("/")[-1], target, external)
    return result


def notes_text(deck, rels):
    note = next((path for kind, path, ext in rels.values()
                 if kind == "notesSlide" and not ext), None)
    if not note or note not in deck.namelist():
        return ""
    root = ET.fromstring(deck.read(note))
    lines = []
    for shape in root.findall(".//{*}sp"):
        if shape.find('.//{*}ph[@type="body"]') is not None:
            for para in shape.findall("./{*}txBody/{*}p"):
                lines.append("".join(t.text or "" for t in para.findall(".//{*}t")))
    return "\n".join(lines).strip()


def clock(seconds):
    return f"{seconds // 60:02}:{seconds % 60:02}"


def inspect(deck, details):
    main = "ppt/presentation.xml"
    slides = ET.fromstring(deck.read(main)).find("{*}sldIdLst")
    order = relationships(deck, main)
    previous_end = 0
    visible = 0
    timed = 0
    warnings = 0
    for number, item in enumerate(slides if slides is not None else [], 1):
        rid = next(value for key, value in item.attrib.items() if key.endswith("}id"))
        part = order[rid][1]
        root = ET.fromstring(deck.read(part))
        rels = relationships(deck, part)
        issues = []
        hidden = root.get("show", "1").lower() in ("0", "false", "off")
        visible += int(not hidden)
        shapes = {s.get("id"): s.get("name", "") for s in root.findall(".//{*}cNvPr")}
        timing = root.find("{*}timing")
        main_seq = root.find('.//{*}cTn[@nodeType="mainSeq"]')
        clicks = [] if main_seq is None else main_seq.findall('.//{*}cTn[@nodeType="clickEffect"]')
        if timing is not None:
            targets = {s.get("spid") for s in timing.iter() if s.get("spid")}
            missing = targets.difference(shapes)
            if missing:
                issues.append("缺少动画对象 " + ", ".join(sorted(missing)))
        for rel_id, (_, target, external) in rels.items():
            if not external and target and target not in deck.namelist():
                issues.append(f"{rel_id} 缺少内部文件 {target}")
        for elem in root.iter():
            for key, value in elem.attrib.items():
                if "/relationships}" in key and value and value not in rels:
                    issues.append("找不到关系 " + value)
        notes = notes_text(deck, rels)
        cues = [int(n) for n in CLICK.findall(notes)]
        if cues and cues != list(range(1, len(clicks) + 1)):
            issues.append(f"备注提示 {cues} 与主序列标记不一致，请放映复核")
        span = TIME.search(notes.partition("\n")[0])
        if span and not hidden:
            minute, second, end_minute, end_second = map(int, span.groups())
            start, end = minute * 60 + second, end_minute * 60 + end_second
            if (visible == 1 or timed == visible - 1) and start != previous_end:
                issues.append(f"起点与上一时间点 {clock(previous_end)} 不连续")
            if end <= start:
                issues.append("时间段无效")
            previous_end = end
            timed += 1
        status = "隐藏" if hidden else "放映"
        print(f"{number:02} {status}  主序列单击标记 {len(clicks)}  "
              f"{notes.partition(chr(10))[0][:72] or '无备注正文'}")
        if details:
            if main_seq is not None:
                for node in main_seq.findall('.//{*}cTn[@presetClass]'):
                    target = node.find(".//{*}spTgt")
                    sid = target.get("spid") if target is not None else "-"
                    print("  ", node.get("nodeType"), node.get("presetClass"),
                          sid, shapes.get(sid, "")[:36])
            for key, (_, target, external) in rels.items():
                if external:
                    print("  ", key, target)
            print(notes)
        for issue in sorted(set(issues)):
            print("  !", issue)
            warnings += 1
    print(f"可见页 {visible}，识别计时 {timed} 页，待核查 {warnings} 项")
    if timed and timed == visible:
        print("计划结束时间", clock(previous_end))
    print("按默认页序检查。自定义放映、交互触发、实际点击次数和画面效果须在放映中核验。")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("deck")
    parser.add_argument("--details", action="store_true", help="含动画对象、外部关系和备注全文")
    args = parser.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")
    with ZipFile(args.deck) as package:
        inspect(package, args.details)
