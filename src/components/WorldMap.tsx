import { useEffect, useMemo, useState } from "react";
import L from "leaflet";
import { MapContainer, TileLayer, Marker, Popup, ZoomControl, useMap, useMapEvents } from "react-leaflet";
import "leaflet/dist/leaflet.css";

interface LocationData {
  id: number;
  type?: string;
  lat: number;
  lng: number;
  status: string;
  location: string;
  scannedAt: string;
  maps_url?: string;
}

interface WorldMapProps {
  locationData: LocationData[];
}

interface ScanGroup {
  key: string;
  lat: number;
  lng: number;
  points: LocationData[];
  genuine: number;
  tampered: number;
  // true when the group covers more than one distinct coordinate (zooming in will split it)
  spread: boolean;
}

const GENUINE = "#22c55e";
const TAMPERED = "#ef4444";
// Scans whose screen positions fall in the same CELL_PX x CELL_PX square are drawn as one marker
const CELL_PX = 44;
const MAX_ZOOM = 18;

const isValidPoint = (p: LocationData) =>
  p.lat && p.lng && !isNaN(p.lat) && !isNaN(p.lng) && p.lat !== 0 && p.lng !== 0;

const isGenuine = (status: string) => status === "genuine";

// Fits the map to the visible markers whenever locationData changes
const MapBoundsHandler = ({ locationData }: { locationData: LocationData[] }) => {
  const map = useMap();

  useEffect(() => {
    const valid = locationData.filter(isValidPoint);

    if (valid.length > 1) {
      map.fitBounds(
        valid.map((p) => [p.lat, p.lng] as [number, number]),
        { padding: [30, 30], maxZoom: 10 }
      );
    } else if (valid.length === 1) {
      map.setView([valid[0].lat, valid[0].lng], 8);
    } else {
      map.setView([20, 0], 2);
    }
  }, [map, locationData]);

  return null;
};

// Diameter in px of a group's marker
const markerSize = (count: number) => Math.round(Math.min(52, 26 + Math.log10(count) * 14));

interface Cluster {
  key: string;
  pts: LocationData[];
  sx: number; // sum of projected x of members
  sy: number;
  alive: boolean;
}

// Largest gap at which two markers can still touch: biggest diameter + 4px margin
const MERGE_GRID_PX = markerSize(Number.MAX_SAFE_INTEGER) + 4;

// Group points into screen-space grid cells at the given zoom level, then merge any
// neighbouring groups whose markers would overlap on screen. The merge uses a spatial
// hash (only nearby groups are compared) so it stays fast with thousands of scans.
const groupPoints = (map: L.Map, points: LocationData[], zoom: number): ScanGroup[] => {
  const cells = new Map<string, Cluster>();
  for (const p of points) {
    const px = map.project([p.lat, p.lng], zoom);
    const key = `${Math.floor(px.x / CELL_PX)}:${Math.floor(px.y / CELL_PX)}`;
    const c = cells.get(key);
    if (c) {
      c.pts.push(p);
      c.sx += px.x;
      c.sy += px.y;
    } else {
      cells.set(key, { key, pts: [p], sx: px.x, sy: px.y, alive: true });
    }
  }

  const clusters = Array.from(cells.values());
  const cx = (c: Cluster) => c.sx / c.pts.length;
  const cy = (c: Cluster) => c.sy / c.pts.length;

  // Merge passes: each pass hashes the current centres, compares neighbours only, and
  // merges overlapping pairs. Stop when a pass finds nothing left to merge.
  for (let pass = 0; pass < 50; pass++) {
    const grid = new Map<string, Cluster[]>();
    for (const c of clusters) {
      if (!c.alive) continue;
      const k = `${Math.floor(cx(c) / MERGE_GRID_PX)}:${Math.floor(cy(c) / MERGE_GRID_PX)}`;
      const bucket = grid.get(k);
      if (bucket) bucket.push(c);
      else grid.set(k, [c]);
    }

    let merged = false;
    for (const a of clusters) {
      if (!a.alive) continue;
      const gx = Math.floor(cx(a) / MERGE_GRID_PX);
      const gy = Math.floor(cy(a) / MERGE_GRID_PX);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (const b of grid.get(`${gx + dx}:${gy + dy}`) ?? []) {
            if (b === a || !b.alive) continue;
            const minGap = (markerSize(a.pts.length) + markerSize(b.pts.length)) / 2 + 4;
            if (Math.hypot(cx(a) - cx(b), cy(a) - cy(b)) < minGap) {
              a.pts.push(...b.pts);
              a.sx += b.sx;
              a.sy += b.sy;
              b.alive = false;
              merged = true;
            }
          }
        }
      }
    }
    if (!merged) break;
  }

  return clusters
    .filter((c) => c.alive)
    .map((c) => {
      const pts = c.pts;
      const genuine = pts.filter((p) => isGenuine(p.status)).length;
      const first = pts[0];
      const centre = map.unproject([cx(c), cy(c)], zoom);
      return {
        key: c.key,
        lat: centre.lat,
        lng: centre.lng,
        // Latest scans first in the popup list
        points: [...pts].sort((a, b) => new Date(b.scannedAt).getTime() - new Date(a.scannedAt).getTime()),
        genuine,
        tampered: pts.length - genuine,
        spread: pts.some((p) => p.lat !== first.lat || p.lng !== first.lng)
      };
    });
};

const iconCache = new Map<string, L.DivIcon>();

// A bubble sized by count, with a ring showing the genuine (green) vs tampered (red)
// split and the count in the middle. A single scan is the same bubble with "1".
const getGroupIcon = (count: number, tampered: number): L.DivIcon => {
  const cacheKey = `${count}:${tampered}`;
  const cached = iconCache.get(cacheKey);
  if (cached) return cached;

  const size = markerSize(count);
  const tamperedDeg = (tampered / count) * 360;
  const ring = `conic-gradient(${TAMPERED} 0deg ${tamperedDeg}deg, ${GENUINE} ${tamperedDeg}deg 360deg)`;
  // 999 -> "999", 2437 -> "2.4k", 10693 -> "10.7k"
  const label = count > 999 ? `${(count / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(count);
  const icon = L.divIcon({
    className: "",
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -size / 2],
    html: `<div style="width:${size}px;height:${size}px;border-radius:50%;background:${ring};padding:4px;box-sizing:border-box;box-shadow:0 1px 4px rgba(0,0,0,.35);cursor:pointer">
      <div style="width:100%;height:100%;border-radius:50%;background:white;display:flex;align-items:center;justify-content:center;font:600 12px/1 system-ui,sans-serif;color:#111827">${label}</div>
    </div>`
  });
  iconCache.set(cacheKey, icon);
  return icon;
};

const ScanRow = ({ point }: { point: LocationData }) => (
  <li className="flex items-center gap-2 py-1.5 border-b border-gray-100 last:border-0">
    <span
      className="inline-block w-2.5 h-2.5 rounded-full flex-shrink-0"
      style={{ background: isGenuine(point.status) ? GENUINE : TAMPERED }}
    />
    <div className="min-w-0 flex-1">
      <div className="font-medium text-gray-900 truncate">
        {point.location}
        {point.type && <span className="ml-1.5 text-[11px] font-normal text-gray-500">{point.type.toUpperCase()}</span>}
      </div>
      <div className="text-[11px] text-gray-500">
        <span className={`capitalize ${isGenuine(point.status) ? "text-green-600" : "text-red-600"}`}>
          {point.status}
        </span>{" "}
        · {new Date(point.scannedAt).toLocaleString()}
      </div>
    </div>
    {point.maps_url && (
      <a
        href={point.maps_url}
        target="_blank"
        rel="noreferrer"
        className="text-[11px] text-[#02bc5f] hover:underline flex-shrink-0">
        Map
      </a>
    )}
  </li>
);

const GroupPopup = ({ group }: { group: ScanGroup }) => {
  const map = useMap();
  const [filter, setFilter] = useState<"all" | "genuine" | "tampered">("all");
  const count = group.points.length;

  const shown = group.points.filter((p) =>
    filter === "all" ? true : filter === "genuine" ? isGenuine(p.status) : !isGenuine(p.status)
  );

  const zoomIn = () => {
    map.closePopup();
    map.fitBounds(
      group.points.map((p) => [p.lat, p.lng] as [number, number]),
      { padding: [40, 40], maxZoom: MAX_ZOOM }
    );
  };

  if (count === 1) {
    return (
      <ul className="text-sm m-0 p-0 list-none">
        <ScanRow point={group.points[0]} />
      </ul>
    );
  }

  const chip = (value: typeof filter, label: string) => (
    <button
      type="button"
      onClick={() => setFilter(value)}
      className={`px-2 py-0.5 rounded-full text-[11px] border ${
        filter === value ? "bg-gray-900 text-white border-gray-900" : "bg-white text-gray-700 border-gray-200"
      }`}>
      {label}
    </button>
  );

  return (
    <div className="text-sm w-64">
      <div className="font-semibold text-gray-900">{count} scans here</div>
      <div className="flex gap-1.5 mt-1.5">
        {chip("all", `All ${count}`)}
        {chip("genuine", `Genuine ${group.genuine}`)}
        {chip("tampered", `Tampered ${group.tampered}`)}
      </div>
      <ul className="mt-2 m-0 p-0 list-none max-h-56 overflow-y-auto pr-1">
        {shown.map((p) => (
          <ScanRow key={p.id} point={p} />
        ))}
        {shown.length === 0 && <li className="py-2 text-gray-500">No {filter} scans here</li>}
      </ul>
      {group.spread && (
        <button
          type="button"
          onClick={zoomIn}
          className="mt-2 w-full text-xs font-medium text-[#02bc5f] hover:text-[#029951] hover:underline">
          Zoom in to separate these locations
        </button>
      )}
    </div>
  );
};

const GroupedMarkers = ({ locationData }: { locationData: LocationData[] }) => {
  const map = useMap();
  const [zoom, setZoom] = useState(map.getZoom());
  // Re-render on every pan so the visible-area filter below is recomputed
  const [, setMoveTick] = useState(0);

  useMapEvents({
    zoomend: () => setZoom(map.getZoom()),
    moveend: () => setMoveTick((t) => t + 1)
  });

  const groups = useMemo(
    () => groupPoints(map, locationData.filter(isValidPoint), zoom),
    [map, locationData, zoom]
  );

  // Only mount markers in (or just around) the visible area, so thousands of scans
  // zoomed in don't mean thousands of DOM markers
  // Read the live bounds at render time (a stored copy can go stale when a re-fit
  // lands on a view without a fresh moveend reaching this component)
  const padded = map.getBounds().pad(0.5);
  const visible = groups.filter((g) => padded.contains([g.lat, g.lng]));

  return (
    <>
      {visible.map((group) => (
        <Marker
          // zoom in the key: a re-grouping after zoom remounts markers (and closes stale popups)
          key={`${zoom}:${group.key}`}
          position={[group.lat, group.lng]}
          icon={getGroupIcon(group.points.length, group.tampered)}
          // Draw groups with tampered scans above purely genuine ones
          zIndexOffset={group.tampered ? 1000 + group.points.length : group.points.length}>
          <Popup minWidth={group.points.length > 1 ? 256 : 200} maxWidth={300}>
            <GroupPopup group={group} />
          </Popup>
        </Marker>
      ))}
    </>
  );
};

const WorldMap = ({ locationData }: WorldMapProps) => {
  const [isMounted, setIsMounted] = useState(false);

  useEffect(() => {
    setIsMounted(true);
  }, []);

  if (!isMounted) {
    return <div className="w-full h-full bg-gray-100 flex items-center justify-center">Loading map...</div>;
  }

  return (
    <div className="relative w-full h-full z-0">
      <MapContainer
        center={[20, 0]}
        zoom={2}
        minZoom={2}
        maxZoom={MAX_ZOOM}
        // Prevent the map from repeating by clamping to world bounds
        maxBounds={[[-90, -180], [90, 180]]}
        maxBoundsViscosity={1.0}
        style={{ height: "100%", width: "100%", borderRadius: "0.375rem" }}
        scrollWheelZoom={true}
        zoomControl={false}>
        <MapBoundsHandler locationData={locationData} />
        <ZoomControl position="bottomright" />
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          noWrap={true}
          // Don't request tiles beyond the world edge (OSM answers those with HTTP 400)
          bounds={[[-90, -180], [90, 180]]}
        />
        <GroupedMarkers locationData={locationData} />
      </MapContainer>
    </div>
  );
};

export default WorldMap;
