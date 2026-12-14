"""Собрать Паркинг с планом Влада и подключением операций Аконса."""

import argparse
import json
import re
from pathlib import Path
import shutil
import subprocess


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("plan_repository", type=Path, help="Локальная копия репозитория pip-boy-3000")
    parser.add_argument("output", type=Path, help="Новая папка для двух страниц")
    args = parser.parse_args()

    git = ["git", "-C", str(args.plan_repository)]
    revision = subprocess.check_output([*git, "rev-parse", "main^{commit}"], text=True).strip()
    plan_html = subprocess.check_output([*git, "show", f"{revision}:index.html"])
    if b"<!doctype html" not in plan_html[:256].lower():
        parser.error("В основной ветке не найден HTML-документ плана.")

    args.output.mkdir()
    plan_dir = args.output / "plan"
    plan_dir.mkdir()
    plan_path = plan_dir / "index.html"
    plan_text = plan_html.decode('utf-8')
    match = re.search(r'^const DATA = (.+);$', plan_text, re.MULTILINE)
    if not match:
        parser.error('В плане не найдены исходные данные.')
    baseline = json.loads(match[1])
    (args.output / 'parkvis-plan.json').write_text(
        json.dumps(baseline, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    plan_text = plan_text[:match.start()] + 'const DATA = { floors: {}, tableIndex: {} };' + plan_text[match.end():]
    plan_path.write_text(plan_text, encoding='utf-8')
    patch = Path(__file__).with_name("visual-portal.patch")
    subprocess.run(["patch", "--batch", "--forward", "--fuzz=0", str(plan_path), "-i", str(patch)], check=True)
    access_patch = Path(__file__).with_name('visual-contractors.patch')
    subprocess.run(["patch", "--batch", "--forward", "--fuzz=0", str(plan_path), "-i", str(access_patch)], check=True)
    filter_patch = Path(__file__).with_name('visual-filter.patch')
    subprocess.run(["patch", "--batch", "--forward", "--fuzz=0", str(plan_path), "-i", str(filter_patch)], check=True)
    shutil.copyfile(Path(__file__).with_name("index.html"), args.output / "index.html")
    print(f"{args.output} — план этажей из коммита {revision}")


if __name__ == "__main__":
    main()
