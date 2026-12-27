import type { RoadRules } from '../src/world/pmtiles-manifest';

const russia: RoadRules = {
  pedestrianPhase: 'parallel', markingColor: 'white', zebraColor: 'white-yellow',
  minorRoadSign: 'giveWay', priorityRoadSigns: true,
};
const turkey: RoadRules = {
  pedestrianPhase: 'exclusive', markingColor: 'white', zebraColor: 'white-yellow',
  minorRoadSign: 'stop', priorityRoadSigns: false,
};

// Extract names are used only when building the manifest. The client reads the entry as written.
export function roadRulesForArchive(url: string): RoadRules | undefined {
  const name = url.replace(/\.pmtiles$/, '').replace(/-(latest|\d{6}|\d{8})$/, '');
  if (name === 'russia' || name.endsWith('-fed-district')) return russia;
  if (name === 'turkey') return turkey;
  if (/^(us|usa|united-states)(-|$)/.test(name)) return { markingColor: 'yellow' };
}
