const ROAD_FACTOR = 1.3; // streets are longer than the straight line
const RIDER_KMPH = 25;

export function distanceKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((bLat - aLat) * rad) / 2) ** 2 +
    Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(((bLng - aLng) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

export function travelMinutes(km: number): number {
  return Math.ceil(((km * ROAD_FACTOR) / RIDER_KMPH) * 60);
}
