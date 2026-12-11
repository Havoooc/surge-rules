#!/usr/bin/env python3
"""
自动根据 modules/ 下的独立模块生成 all-in-one-adblock.sgmodule 合集。
排除合集自身及独立的网络面板、Wi-Fi Calling 模块。
"""
import os
import re
import argparse
import json
from pathlib import Path

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(SCRIPT_DIR)
MODULES_DIR = os.path.join(REPO_ROOT, "modules")
OUTPUT_FILE = os.path.join(MODULES_DIR, "all-in-one-adblock.sgmodule")

EXCLUDE_MODULES = {
    "all-in-one-adblock.sgmodule",
    "network-info.sgmodule",
    "ultra-paygo-wifi-calling.sgmodule"
}

def clean_block(lines):
    """去除首尾多余空行，但保留内部注释和规则。"""
    while lines and not lines[0].strip():
        lines.pop(0)
    while lines and not lines[-1].strip():
        lines.pop()
    return lines

def parse_module(filepath, collection=False):
    with open(filepath, "r", encoding="utf-8") as f:
        content = f.read()

    meta = {}
    sections = {}
    current_section = None
    cur_lines = []

    for line in content.splitlines():
        stripped = line.strip()
        if stripped.startswith("#!"):
            m = re.match(r"^#!([^=]+)=(.*)$", stripped)
            if m:
                meta[m.group(1).strip()] = m.group(2).strip()
            continue

        sec_match = re.match(r"^\[([a-zA-Z0-9 _-]+)\]", stripped)
        if sec_match:
            if current_section:
                sections[current_section] = clean_block(cur_lines)
            current_section = sec_match.group(1).strip()
            if current_section in sections:
                raise ValueError(f"{filepath}: duplicate section {current_section}")
            cur_lines = []
            continue

        if current_section is not None:
            cur_lines.append(line)

    if current_section:
        sections[current_section] = clean_block(cur_lines)

    supported = {"General", "Rule", "URL Rewrite", "Map Local", "Body Rewrite", "Script", "MITM", "Panel"}
    if set(sections) - supported:
        raise ValueError(f"{filepath}: unsupported sections {set(sections) - supported}")
    if collection and "Panel" in sections:
        raise ValueError(f"{filepath}: Panel is unsupported in collection")
    for section, keys in [("General", {"skip-proxy", "always-real-ip"}), ("MITM", {"hostname"})]:
        if not collection: continue
        for line in sections.get(section, []):
            if line.strip() and not line.lstrip().startswith("#") and line.split("=", 1)[0].strip() not in keys:
                raise ValueError(f"{filepath}: unsupported {section} key")
    return meta, sections

def filter_section_lines(fname, section_name, lines, omit_lines):
    """按声明式清单精确剔除合集中与独立模块重复的条目，要求每条 omit 必须命中。"""
    if not omit_lines:
        return list(lines)
    omit_set = set(omit_lines)
    matched = set()
    kept = []
    for line in lines:
        stripped = line.strip()
        if stripped in omit_set:
            matched.add(stripped)
            continue
        kept.append(line)
    missing = [item for item in omit_lines if item not in matched]
    if missing:
        raise ValueError(f"{fname} [{section_name}]: unmatched omit entries: {missing}")
    kept = clean_block(kept)
    if not any(l.strip() and not l.lstrip().startswith("#") for l in kept):
        return []
    return kept

def build(check=False):
    manifest = json.loads(Path(MODULES_DIR, "collection.json").read_text())
    version = manifest["version"]
    if not isinstance(version, str) or not re.fullmatch(r"[0-9]{4}\.[0-9]{2}\.[0-9]{2}\.[1-9][0-9]*", version):
        raise ValueError("Invalid collection version; expected YYYY.MM.DD.N")
    if version.rsplit(".", 1)[0].replace(".", "-") != manifest["date"]:
        raise ValueError("Collection version date must match manifest date")
    module_files = [os.path.join(MODULES_DIR, name) for name in manifest["modules"]]
    if len(module_files) != len(set(module_files)):
        raise ValueError("Duplicate collection entries")
    if any(Path(name).name != name or not name.endswith(".sgmodule") for name in manifest["modules"]):
        raise ValueError("Invalid collection filename")
    omit_config = manifest.get("omit", {})
    if not isinstance(omit_config, dict):
        raise ValueError("Invalid omit config; expected object")
    unknown_omit = set(omit_config) - set(manifest["modules"])
    if unknown_omit:
        raise ValueError(f"omit references modules not in collection: {sorted(unknown_omit)}")
    parsed = []

    for path in module_files:
        fname = os.path.basename(path)
        if fname in EXCLUDE_MODULES:
            continue
        meta, sections = parse_module(path, collection=True)
        if meta.get("arguments") and fname != "tieba-adblock.sgmodule":
            raise ValueError(f"{fname}: collection arguments require explicit mapping")
        name = meta.get("name", fname)
        parsed.append((fname, name, meta, sections))

    general_skip_proxy = set()
    general_always_real_ip = set()
    mitm_hosts = []

    rules_by_module = []
    rewrites_by_module = []
    map_locals_by_module = []
    body_rewrites_by_module = []
    scripts_by_module = []

    for fname, name, meta, sections in parsed:
        mod_omit = omit_config.get(fname, {})
        if not isinstance(mod_omit, dict):
            raise ValueError(f"{fname}: invalid omit entry")
        allowed_omit_sections = {"Rule", "URL Rewrite", "Map Local", "Body Rewrite", "Script", "MITM"}
        if set(mod_omit) - allowed_omit_sections:
            raise ValueError(f"{fname}: unsupported omit sections {set(mod_omit) - allowed_omit_sections}")

        # General
        if "General" in sections:
            for l in sections["General"]:
                stripped = l.strip()
                if stripped.startswith("skip-proxy"):
                    parts = stripped.split("=", 1)[1].replace("%APPEND%", "").split(",")
                    for p in parts:
                        p = p.strip()
                        if p:
                            general_skip_proxy.add(p)
                elif stripped.startswith("always-real-ip"):
                    parts = stripped.split("=", 1)[1].replace("%APPEND%", "").split(",")
                    for p in parts:
                        p = p.strip()
                        if p:
                            general_always_real_ip.add(p)

        # Rule
        if "Rule" in sections and sections["Rule"]:
            block = filter_section_lines(fname, "Rule", sections["Rule"], mod_omit.get("Rule", []))
            if block:
                rules_by_module.append((name, block))

        # URL Rewrite
        if "URL Rewrite" in sections and sections["URL Rewrite"]:
            block = filter_section_lines(fname, "URL Rewrite", sections["URL Rewrite"], mod_omit.get("URL Rewrite", []))
            if block:
                rewrites_by_module.append((name, block))

        # Map Local
        if "Map Local" in sections and sections["Map Local"]:
            block = filter_section_lines(fname, "Map Local", sections["Map Local"], mod_omit.get("Map Local", []))
            if block:
                map_locals_by_module.append((name, block))

        # Body Rewrite
        if "Body Rewrite" in sections and sections["Body Rewrite"]:
            block = filter_section_lines(fname, "Body Rewrite", sections["Body Rewrite"], mod_omit.get("Body Rewrite", []))
            if block:
                body_rewrites_by_module.append((name, block))

        # Script
        if "Script" in sections and sections["Script"]:
            cleaned_scripts = []
            for l in sections["Script"]:
                # 统一贴吧参数名
                l = l.replace("{{{隐藏推荐页视频帖子}}}", "{{{贴吧隐藏推荐页视频帖子}}}")
                cleaned_scripts.append(l)
            cleaned_scripts = filter_section_lines(fname, "Script", cleaned_scripts, mod_omit.get("Script", []))
            if cleaned_scripts:
                scripts_by_module.append((name, cleaned_scripts))

        # MITM
        omit_mitm = set(mod_omit.get("MITM", []))
        matched_mitm = set()
        if "MITM" in sections:
            for l in sections["MITM"]:
                stripped = l.strip()
                if stripped.startswith("hostname"):
                    parts = stripped.split("=", 1)[1].replace("%APPEND%", "").split(",")
                    for p in parts:
                        p = p.strip()
                        if not p:
                            continue
                        if p in omit_mitm:
                            matched_mitm.add(p)
                            continue
                        if p not in mitm_hosts:
                            mitm_hosts.append(p)
        missing_mitm = [h for h in mod_omit.get("MITM", []) if h not in matched_mitm]
        if missing_mitm:
            raise ValueError(f"{fname} [MITM]: unmatched omit hosts: {missing_mitm}")

    out = []
    today = manifest["date"]
    out.append("#!name=Havoc全能去广告合集")
    out.append(f"#!desc=版本 v{version}｜整合仓库内去广告模块、HTTPDNS 稳妥拦截与国内银行 VPN 兼容；保留独立模块以便排错和回退。")
    out.append("#!author=Havoooc")
    out.append("#!category=去广告")
    out.append("#!homepage=https://github.com/Havoooc/surge-rules")
    out.append("#!icon=https://raw.githubusercontent.com/Koolson/Qure/master/IconSet/Color/Advertising.png")
    out.append(f"#!date={today}")
    out.append("#!arguments=贴吧隐藏推荐页视频帖子:false")
    out.append("#!arguments-desc=- 贴吧隐藏推荐页视频帖子：[true, false]，默认关闭。")
    out.append("")

    # 1. General
    out.append("[General]")
    out.append("# 国内银行 VPN 兼容 General 部分：多个国内 App 共用的网络连通性检测")
    out.append("# 包括中行缤纷生活、光大及部分地方银行场景；建行、中国银行和交通银行使用公开配置中反复出现的银行域名后缀")
    sorted_skip = sorted(general_skip_proxy)
    out.append(f"skip-proxy = %APPEND% {', '.join(sorted_skip)}")
    out.append("# 避免运营商登录及部分金融 App 域名受到 Fake-IP 影响")
    out.append("# 平安和招商银行仅加入 always-real-ip，不跳过规则策略，也不拦截业务接口")
    sorted_real_ip = sorted(general_always_real_ip)
    out.append(f"always-real-ip = %APPEND% {', '.join(sorted_real_ip)}")
    out.append("")

    # 2. Rule
    out.append("[Rule]")
    for mod_name, lines in rules_by_module:
        out.append(f"# > {mod_name}")
        out.extend(lines)
        out.append("")

    # 3. URL Rewrite
    if rewrites_by_module:
        out.append("[URL Rewrite]")
        for mod_name, lines in rewrites_by_module:
            out.append(f"# > {mod_name}")
            out.extend(lines)
            out.append("")

    # 4. Map Local
    if map_locals_by_module:
        out.append("[Map Local]")
        for mod_name, lines in map_locals_by_module:
            out.append(f"# > {mod_name}")
            out.extend(lines)
            out.append("")

    # 5. Body Rewrite
    if body_rewrites_by_module:
        out.append("[Body Rewrite]")
        for mod_name, lines in body_rewrites_by_module:
            out.append(f"# > {mod_name}")
            out.extend(lines)
            out.append("")

    # 6. Script
    if scripts_by_module:
        out.append("[Script]")
        for mod_name, lines in scripts_by_module:
            out.append(f"# > {mod_name}")
            out.extend(lines)
            out.append("")

    # 7. MITM
    out.append("[MITM]")
    out.append(f"hostname = %APPEND% {', '.join(mitm_hosts)}")
    out.append("")

    rendered = "\n".join(out)
    if check:
        if Path(OUTPUT_FILE).read_text() != rendered:
            raise SystemExit("Collection is stale; run scripts/build-all-in-one.py")
    else:
        Path(OUTPUT_FILE).write_text(rendered, encoding="utf-8")

    print(f"✅ Successfully compiled {OUTPUT_FILE}")
    print(f"   Modules included: {len(parsed)}")
    print(f"   Total lines: {len(out)}")
    print(f"   MITM hostnames: {len(mitm_hosts)}")

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    build(parser.parse_args().check)
