"""Собрать Паркинг с планом Влада и подключением операций Аконса."""

import argparse
import json
import re
from pathlib import Path
import shutil
import subprocess


LOBBY = 'Гостевой холл'
LOBBY_NAMES = {'Лифтовый холл', 'Лифтовой холл', 'Тамбур-шлюз (ЛХ)', 'Тамбур-шлюз (ЛХ/ПБЗ)'}
MANAGEMENT_NAME = 'Управляющая компания'
# ВЛКЛ03-АР-П-3, листы 2–3 и 20–21. Коридор 7.-3.27 имеет марку У.1.
MANAGEMENT_ROOMS = {
    *(f'3.-1.{n}' for n in range(530, 546)),
    *(f'7.-3.{n:02d}' for n in range(8, 20)),
    '7.-3.27',
}


def prepare_management_rooms(baseline):
    """В экспликации П3 и на плане 3 обозначают один и тот же блок."""
    found = set()
    for entry in baseline['tableIndex'].values():
        number = entry['number'].removeprefix('П')
        if number in MANAGEMENT_ROOMS:
            entry['name'] = MANAGEMENT_NAME
            found.add(number)
    for floor in baseline['floors'].values():
        for room in floor['rooms']:
            number = room['id'].removeprefix('П')
            if number in MANAGEMENT_ROOMS:
                room['name'] = room['tableName'] = MANAGEMENT_NAME
                found.add(number)
    missing = MANAGEMENT_ROOMS - found
    if missing:
        raise ValueError(f'На плане отсутствуют помещения УК: {sorted(missing)}')


def prepare_lobbies(baseline):
    """Единый тип для контуров чертежа и привязок из справочника."""
    for entry in baseline['tableIndex'].values():
        if entry['name'] in LOBBY_NAMES:
            entry['name'] = LOBBY
    for floor in baseline['floors'].values():
        for room in floor['rooms']:
            if (room.get('tableName') or room.get('name')) in LOBBY_NAMES:
                room['name'] = room['tableName'] = LOBBY

    # В исходном плане 1.-1.12 привязан к кладовой. Применяем поправку
    # только к исходному ошибочному контуру и тем же стенам между шахтами.
    floor = baseline['floors']['-1']
    old = [[8040.8, 6453.3], [6164.8, 6453.3], [6164.8, 5953.3], [5864.8, 5953.3],
           [5864.8, 4613.3], [8054.8, 4613.3], [8040.8, 6453.3]]
    for room in floor['rooms']:
        if room['id'] != '1.-1.12' or room['exterior'] != old or room.get('tableName') != LOBBY:
            continue
        outline = [[196353.7, 3258.3], [196353.7, 10393.3], [198703.7, 10393.3],
                   [198703.7, 3258.3], [196353.7, 3258.3]]
        if not all([p, q] in floor['walls'] or [q, p] in floor['walls']
                   for p, q in zip(outline, outline[1:])):
            raise ValueError('Изменились стены холла 1.-1.12. Проверьте привязку на плане.')
        room['exterior'] = outline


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
    prepare_lobbies(baseline)
    prepare_management_rooms(baseline)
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
    work_patch = Path(__file__).with_name('visual-work.patch')
    subprocess.run(["patch", "--batch", "--forward", "--fuzz=0", str(plan_path), "-i", str(work_patch)], check=True)
    type_patch = Path(__file__).with_name('visual-type-groups.patch')
    subprocess.run(["patch", "--batch", "--forward", "--fuzz=0", str(plan_path), "-i", str(type_patch)], check=True)
    height_patch = Path(__file__).with_name('visual-heights.patch')
    subprocess.run(["patch", "--batch", "--forward", "--fuzz=0", str(plan_path), "-i", str(height_patch)], check=True)
    multi_patch = Path(__file__).with_name('visual-multiselect.patch')
    subprocess.run(["patch", "--batch", "--forward", "--fuzz=0", str(plan_path), "-i", str(multi_patch)], check=True)
    shutil.copyfile(Path(__file__).with_name("index.html"), args.output / "index.html")
    print(f"{args.output} — план этажей из коммита {revision}")


if __name__ == "__main__":
    main()
