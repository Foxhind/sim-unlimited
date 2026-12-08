#!/usr/bin/env python3
"""Build the game's tulip bands from the public-domain PDOK/RVO crop register.

Run with Python 3 and Shapely: python3 tiles/build-tulip-fields.py
"""
import gzip
from hashlib import sha256
import json
import math
from pathlib import Path
import random
from urllib.parse import urlencode
from urllib.request import urlopen
from xml.etree import ElementTree

from shapely import Polygon, affinity, box, make_valid, set_precision
from shapely.geometry import shape

YEAR = 2025
TULIP_CODE = 1004
PAGE_SIZE = 1000
WFS = 'https://service.pdok.nl/rvo/brpgewaspercelen/wfs/v1_0'
OUTPUT = Path(__file__).resolve().parents[1] / 'public' / f'tulip-fields-{YEAR}.bin'
COLOURS = 8


def fetch_parcels():
    def equals(key, value):
        return (f'<fes:PropertyIsEqualTo><fes:ValueReference>{key}</fes:ValueReference>'
                f'<fes:Literal>{value}</fes:Literal></fes:PropertyIsEqualTo>')

    query = {
        'service': 'WFS', 'version': '2.0.0', 'request': 'GetFeature',
        'typeNames': 'brpgewaspercelen:BrpGewas',
        'filter': ('<fes:Filter xmlns:fes="http://www.opengis.net/fes/2.0"><fes:And>'
                   + equals('gewascode', TULIP_CODE) + equals('jaar', YEAR)
                   + '</fes:And></fes:Filter>'),
    }

    def request(**parameters):
        return urlopen(f'{WFS}?{urlencode(query | parameters)}', timeout=90)

    with request(resultType='hits') as response:
        total = int(ElementTree.parse(response).getroot().attrib['numberMatched'])
    parcels = {}
    for offset in range(0, total, PAGE_SIZE):
        with request(outputFormat='application/json', srsName='EPSG:4326', sortBy='fuuid',
                     startIndex=offset, count=PAGE_SIZE) as response:
            for feature in json.load(response)['features']:
                props = feature['properties']
                if (props['gewascode'], props['jaar'], props['status']) != (TULIP_CODE, YEAR, 'Definitief'):
                    raise ValueError(f'Unexpected crop record: {feature["id"]}')
                parcels[feature['id']] = feature['geometry']
        print(f'Received {len(parcels)}/{total} tulip parcels', flush=True)
    if not total or len(parcels) != total:
        raise ValueError(f'Expected {total} unique parcels, got {len(parcels)}')
    return sorted(parcels.items())


def polygons(geometry):
    if isinstance(geometry, Polygon) and not geometry.is_empty:
        yield geometry
    elif hasattr(geometry, 'geoms'):
        for part in geometry.geoms:
            yield from polygons(part)


def field_bands(parcel, rng):
    lon, lat = parcel.centroid.coords[0]
    metres_lat = 111_195
    metres_lon = metres_lat * math.cos(math.radians(lat))
    metres = affinity.affine_transform(parcel, [metres_lon, 0, 0, metres_lat, -lon * metres_lon, -lat * metres_lat])
    metres = metres.simplify(0.7, preserve_topology=True)
    rectangle = metres.minimum_rotated_rectangle
    if not isinstance(rectangle, Polygon) or metres.area < 50:
        return
    corners = list(rectangle.exterior.coords)
    dx, dy = max(((bx - ax, by - ay) for (ax, ay), (bx, by) in zip(corners, corners[1:])),
                 key=lambda edge: math.hypot(*edge))
    angle = math.atan2(dy, dx) % math.pi
    along = affinity.rotate(metres, -angle, origin=(0, 0), use_radians=True)
    left, bottom, right, top = along.bounds
    width = top - bottom
    # Beds run along the long axis. Leave headlands and access tracks between colour blocks.
    planted = along.buffer(-min(2.2, width * 0.09), join_style='mitre')
    count = max(1, min(12, round(width / rng.uniform(14, 26))))
    step = width / count
    gap = min(1.4, step * 0.12)
    colours = rng.sample(range(COLOURS), 3)
    for row in range(count):
        low = bottom + row * step + gap / 2
        bed = planted.intersection(box(left, low, right, low + step - gap))
        # Give the field one dominant cultivar, with smaller blocks of two other colours.
        block = (row + count // 3 + len(colours)) % count
        colour = colours[0 if block < count * 0.55 else 1 if block < count * 0.82 else 2]
        geographic = affinity.affine_transform(
            affinity.rotate(bed, angle, origin=(0, 0), use_radians=True),
            [1 / metres_lon, 0, 0, 1 / metres_lat, lon, lat],
        )
        for piece in polygons(set_precision(geographic, 1e-6)):
            if piece.area * metres_lat * metres_lon < 8:
                continue
            rings = [piece.exterior, *piece.interiors]
            yield [colour, [[[round(x, 6), round(y, 6)] for x, y in ring.coords[:-1]] for ring in rings]]


def main():
    parcels = fetch_parcels()
    bands = []
    for id_, geometry in parcels:
        # A stable seed keeps the same cultivars on every run and across tile boundaries.
        rng = random.Random(int.from_bytes(sha256(id_.encode()).digest()[:8], 'big'))
        for parcel in polygons(make_valid(shape(geometry))):
            bands.extend(field_bands(parcel, rng))
    data = json.dumps(bands, separators=(',', ':')).encode()
    compressed = gzip.compress(data, compresslevel=9, mtime=0)
    temporary = OUTPUT.with_suffix('.tmp')
    temporary.write_bytes(compressed)
    temporary.replace(OUTPUT)
    print(f'{len(parcels)} parcels, {len(bands)} bands, {len(compressed):,} bytes → {OUTPUT}')


if __name__ == '__main__':
    main()
