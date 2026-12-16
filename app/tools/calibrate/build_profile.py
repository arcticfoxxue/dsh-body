# -*- coding: utf-8 -*-
"""标定第 2 步（P1）：把涂色图 + 套件换算成 pet-profile.json。

用法（一般由 build-profile.mjs 调起，不用手跑）：
  python build_profile.py --painted painted.png --kit kit.json --out pet-profile.json
                          [--cols 120] [--rows 200] [--preview preview.png]

做的事，和当初给大肥鱼标定是同一套：
  1) 每像素按调色板判定它属于哪个区（先查精确色，再退最近色）；
  2) 用套件里的三个点解出「图片像素 → 模型坐标」的仿射；
  3) 把区点格点化成 cols×rows 的多数表决表，再 3×3 补三次空洞；
  4) 脚锚点 = 最下面 2% 那一带的均值（模型坐标），写入 fx/fy；
  5) 合并旧的 partGrid/partKind/splits（换模型时保留用户已有的部件表）。
不依赖 numpy：只用标准库 + Pillow 读图，3×3 线性方程用 Cramer 法则。
"""
import argparse
import json
import os
import sys
from collections import Counter

from PIL import Image

ZONES = [
    'head', 'face', 'mouth', 'hair', 'ear', 'neck', 'chest', 'breast_l', 'breast_r',
    'nipple_l', 'nipple_r', 'waist', 'belly', 'crotch', 'thigh_up', 'skirt', 'thigh_in',
    'thigh_out', 'knee', 'calf', 'ankle', 'foot', 'hand', 'arm', 'tail', 'shoulder_l',
    'shoulder_r', 'body',
]
ZONE_CH = {
    'head': 'h', 'face': 'f', 'mouth': 'm', 'hair': 'a', 'ear': 'e', 'neck': 'n',
    'chest': 'c', 'breast_l': 'L', 'breast_r': 'R', 'nipple_l': 'i', 'nipple_r': 'I',
    'waist': 'w', 'belly': 'b', 'crotch': 'C', 'thigh_up': 'U', 'skirt': 's',
    'thigh_in': 't', 'thigh_out': 'T', 'knee': 'k', 'calf': 'A', 'ankle': 'z',
    'foot': 'o', 'hand': 'd', 'arm': 'r', 'tail': 'Y', 'body': 'y',
    'shoulder_l': 'S', 'shoulder_r': 'N',
}


def hex_rgb(h):
    s = str(h).lstrip('#')
    return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16))


def solve3(m, v):
    """解 3x3 线性方程 m·x = v（Cramer 法则）。m 是 3x3（行优先的列表）。"""
    def det(a):
        return (a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1])
                - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0])
                + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]))
    D = det(m)
    if abs(D) < 1e-9:
        raise SystemExit('三个画布点共线，解不出仿射；换一组点重取 kit')
    out = []
    for col in range(3):
        mm = [row[:] for row in m]
        for r in range(3):
            mm[r][col] = v[r]
        out.append(det(mm) / D)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--painted', required=True)
    ap.add_argument('--kit', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--cols', type=int, default=120)
    ap.add_argument('--rows', type=int, default=200)
    ap.add_argument('--preview', default='')
    ap.add_argument('--no-merge', action='store_true')
    a = ap.parse_args()

    kit = json.load(open(a.kit, encoding='utf-8'))
    palette = {z: hex_rgb(h) for z, h in kit.get('palette', {}).items() if z in ZONE_CH}
    if not palette:
        raise SystemExit('kit.json 里没有 palette')
    pts = kit['points']
    xs = [p['cx'] for p in pts]
    ys = [p['cy'] for p in pts]
    m = [[xs[0], ys[0], 1.0], [xs[1], ys[1], 1.0], [xs[2], ys[2], 1.0]]
    ca = solve3(m, [p['nx'] for p in pts])   # nx = ca0*cx + ca1*cy + ca2
    cb = solve3(m, [p['ny'] for p in pts])   # ny = cb0*cx + cb1*cy + cb2
    vx, vy = kit['view']['w'], kit['view']['h']

    im = Image.open(a.painted)
    im = im.convert('RGBA')
    W, H = im.size
    scale = float(kit.get('image', {}).get('scale') or (W / vx))
    px = im.load()

    cache = {}
    pts_by_zone = {z: [] for z in palette}
    unknown = 0
    for iy in range(H):
        for ix in range(W):
            r, g, b, al = px[ix, iy]
            if al < 128:
                continue
            key = (r, g, b)
            z = cache.get(key)
            if z is None:
                best, bd = None, 1e9
                for zz, (pr, pg, pb) in palette.items():
                    d = abs(pr - r) + abs(pg - g) + abs(pb - b)
                    if d < bd:
                        bd, best = d, zz
                z = best if bd <= 30 else ''
                cache[key] = z
            if not z:
                unknown += 1
                continue
            cx = (ix + 0.5) / scale
            cy = (iy + 0.5) / scale
            nx = ca[0] * cx + ca[1] * cy + ca[2]
            ny = cb[0] * cx + cb[1] * cy + cb[2]
            pts_by_zone[z].append((nx, ny))

    total = sum(len(v) for v in pts_by_zone.values())
    if total < 500:
        raise SystemExit('涂色像素太少（%d），检查 painted.png 是不是覆盖在 base.png 上、颜色是否取自 kit 调色板' % total)

    allp = [(nx, ny) for v in pts_by_zone.values() for nx, ny in v]
    nx0, nx1 = min(p[0] for p in allp), max(p[0] for p in allp)
    ny0, ny1 = min(p[1] for p in allp), max(p[1] for p in allp)

    cols, rows = a.cols, a.rows
    cells = [[Counter() for _ in range(cols)] for _ in range(rows)]
    for z, lst in pts_by_zone.items():
        for nx, ny in lst:
            cx = min(cols - 1, max(0, int((nx - nx0) / max(1e-9, nx1 - nx0) * cols)))
            cy = min(rows - 1, max(0, int((ny1 - ny) / max(1e-9, ny1 - ny0) * rows)))
            cells[cy][cx][z] += 1

    lines = []
    for r_ in range(rows):
        s = ''
        for c_ in range(cols):
            cc = cells[r_][c_]
            s += ZONE_CH[cc.most_common(1)[0][0]] if cc else '.'
        lines.append(s)
    filled0 = sum(1 for row in lines for ch in row if ch != '.')
    for _ in range(3):
        nxt = []
        for r_ in range(rows):
            row = ''
            for c_ in range(cols):
                if lines[r_][c_] != '.':
                    row += lines[r_][c_]
                    continue
                cnt = Counter()
                for dr in (-1, 0, 1):
                    for dc in (-1, 0, 1):
                        rr, cc2 = r_ + dr, c_ + dc
                        if 0 <= rr < rows and 0 <= cc2 < cols and lines[rr][cc2] != '.':
                            cnt[lines[rr][cc2]] += 1
                row += cnt.most_common(1)[0][0] if cnt else '.'
            nxt.append(row)
        lines = nxt

    # 脚锚点：最下面 2% 的带（脚几乎不动，最适合当平移锚点）
    band = [p for p in allp if p[1] < ny0 + 0.02]
    fx = sum(p[0] for p in band) / len(band)
    fy = ny0

    used = sorted({ch for row in lines for ch in row if ch != '.'})
    zones = {ch: next(z for z, c in ZONE_CH.items() if c == ch) for ch in used}
    pmap = {
        'x0': round(nx0, 6), 'x1': round(nx1, 6), 'y0': round(ny0, 6), 'y1': round(ny1, 6),
        'cols': cols, 'rows': rows,
        'ax': 0.0, 'ay': 0.0,
        'fx': round(fx, 6), 'fy': round(fy, 6),
        'rows_': lines,
    }

    out = {
        'version': 1,
        'name': kit.get('name') or 'my-model',
        'model3': '',
        'note': '由 tools/calibrate 生成：涂色图 → 模型坐标格表',
        'zones': zones,
        'pmap': pmap,
        'partGrid': {},
        'partKind': {},
        'splits': [],
    }
    if not a.no_merge and os.path.exists(a.out):
        try:
            old = json.load(open(a.out, encoding='utf-8'))
            for k in ('model3', 'partGrid', 'partKind', 'splits', 'name'):
                if old.get(k):
                    out[k] = old[k]
            if old.get('zones'):
                out['zones'] = {**old['zones'], **zones}
        except Exception as e:
            print('（旧档案读不出来，按新档案写：%s）' % e)

    with open(a.out, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, indent=1)

    if a.preview:
        SC = 4
        prev = Image.new('RGB', (cols * SC, rows * SC), (24, 24, 24))
        ppx = prev.load()
        for r_ in range(rows):
            for c_ in range(cols):
                ch = lines[r_][c_]
                if ch == '.':
                    continue
                z = next((zz for zz, cc in ZONE_CH.items() if cc == ch), None)
                if not z:
                    continue
                col = hex_rgb(kit['palette'][z])
                for yy in range(r_ * SC, r_ * SC + SC):
                    for xx in range(c_ * SC, c_ * SC + SC):
                        ppx[xx, yy] = col
        prev.save(a.preview)

    print(json.dumps({
        'ok': True,
        'out': os.path.abspath(a.out),
        'pixels': total,
        'unknown': unknown,
        'zones': len(used),
        'chars': ''.join(used),
        'filledPct': round(100.0 * sum(1 for row in lines for ch in row if ch != '.') / (cols * rows), 1),
        'filledBefore': round(100.0 * filled0 / (cols * rows), 1),
        'extent': [round(nx0, 4), round(nx1, 4), round(ny0, 4), round(ny1, 4)],
        'foot': [round(fx, 4), round(fy, 4)],
        'preview': a.preview or None,
    }, ensure_ascii=False))


if __name__ == '__main__':
    sys.exit(main())
