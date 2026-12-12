type Tags = Record<string, string>;

const RAIL_MODES = ['train', 'tram', 'light_rail', 'subway'];
const STATION = /^(station|halt)$/;
const CROSSING = /^(level_crossing|crossing)$/;
const TRACK_POINT = /^(signal|switch|level_crossing|crossing)$/;

export const RAIL_TRACK_POINT_SELECTOR = `node["railway"~"${TRACK_POINT.source}"]`;
export const RAIL_SITE_SELECTORS = ['node', 'way', 'relation'].flatMap((type) => {
  const suffix = type === 'relation' ? '["type"="multipolygon"]' : '';
  return [
    `${type}["railway"~"^(platform|station|halt)$"]${suffix}`,
    ...RAIL_MODES.map((mode) => `${type}["public_transport"~"^(platform|station)$"]["${mode}"="yes"]${suffix}`),
  ];
});

export const isRailCrossing = (tags: Tags): boolean => CROSSING.test(tags.railway);
export const isRailTrackPoint = (tags: Tags): boolean => TRACK_POINT.test(tags.railway);
export const isRailPlatform = (tags: Tags): boolean => tags.railway === 'platform' ||
  (tags.public_transport === 'platform' && RAIL_MODES.some((mode) => tags[mode] === 'yes'));
export const isRailStation = (tags: Tags): boolean => STATION.test(tags.railway) ||
  (tags.public_transport === 'station' && RAIL_MODES.some((mode) => tags[mode] === 'yes'));
export const isRailSite = (tags: Tags): boolean => isRailPlatform(tags) || isRailStation(tags);
