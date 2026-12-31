"""Extract dry climate zones from Beck et al. (1991–2020, 0.5 degree grid).

Run from the repository root with the GeoTIFF archive from
https://doi.org/10.6084/m9.figshare.21789074 (CC BY 4.0). Requires Pillow.
"""

import io
import itertools
import json
import sys
import zipfile
from pathlib import Path

from PIL import Image

with zipfile.ZipFile(sys.argv[1]) as archive:
    with Image.open(io.BytesIO(archive.read("1991_2020/koppen_geiger_0p5.tif"))) as image:
        assert image.size == (720, 360)
        assert image.tag_v2[33550][:2] == (0.5, 0.5)
        rows = []
        for y in range(image.height):
            cells = (image.getpixel((x, y)) for x in range(image.width))
            spans = []
            start = 0
            for zone, group in itertools.groupby(cells):
                end = start + sum(1 for _ in group)
                if 4 <= zone <= 10:
                    spans.extend((start, end, zone))
                start = end
            rows.append(json.dumps(spans, separators=(",", ":")))

Path("src/world/aridity.json").write_text("[\n" + ",\n".join(rows) + "\n]\n")
