"""Собрать Паркинг с планом Влада и подключением операций Аконса."""

import argparse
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
    plan_path.write_bytes(plan_html)
    patch = Path(__file__).with_name("visual-portal.patch")
    subprocess.run(["patch", "--batch", "--forward", "--fuzz=0", str(plan_path), "-i", str(patch)], check=True)
    shutil.copyfile(Path(__file__).with_name("index.html"), args.output / "index.html")
    print(f"{args.output} — план этажей из коммита {revision}")


if __name__ == "__main__":
    main()
