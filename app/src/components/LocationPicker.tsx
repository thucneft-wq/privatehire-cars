import { useMemo, useState } from "react";
import destinationHero from "../assets/destination-hero.png";
import AppBar from "./AppBar";
import Icon, { type IconName } from "./Icon";
import MobileFrame from "./MobileFrame";
import { DESTINATION_SUGGESTIONS, PICKUP_SUGGESTIONS, searchLocations, type MockLocation } from "../data/locations";

const FONT = "font-['Inter',sans-serif]";
const CARD = "rounded-2xl bg-white shadow-[0px_1px_3px_rgba(15,23,42,0.06)]";

export type LocationTarget = "pickup" | "destination";
export type LocationPickerView = "search" | "map";

export interface SelectedLocationValue {
  address: string;
  lat: string;
  lng: string;
  latNum: number;
  lngNum: number;
  x: number;
  y: number;
}

interface PinInfo {
  title: string;
  address: string;
  fullValue: string;
  icon: IconName;
}

const HUB_PIN_POSITIONS: Record<string, { x: number; y: number }> = {
  "man-piccadilly": { x: 62, y: 34 },
  "man-piccadilly-dest": { x: 62, y: 34 },
  "park-avenue": { x: 54, y: 66 },
  mediacity: { x: 24, y: 46 },
  "man-airport-hub": { x: 46, y: 78 },
  "man-t2": { x: 50, y: 42 },
  "man-airport-t1": { x: 42, y: 54 },
  "man-victoria": { x: 56, y: 22 },
  "lowry-hotel": { x: 34, y: 34 },
  etihad: { x: 80, y: 38 },
};

export function coordsFromPin(pin: { x: number; y: number }): {
  lat: string;
  lng: string;
  latNum: number;
  lngNum: number;
} {
  const latNum = Number((53.505 - (pin.y / 100) * 0.16).toFixed(4));
  const lngNum = Number((-2.335 + (pin.x / 100) * 0.15).toFixed(4));
  return {
    lat: latNum.toFixed(4),
    lng: Math.abs(lngNum).toFixed(4),
    latNum,
    lngNum,
  };
}

export function resolveInitialLocation(
  address: string,
  target: LocationTarget,
  existingCoords?: { x: number; y: number; lat: string; lng: string; latNum?: number; lngNum?: number } | null,
): {
  pin: { x: number; y: number };
  info: PinInfo;
  coords: { lat: string; lng: string; latNum: number; lngNum: number };
} {
  const trimmed = address.trim();
  const list = target === "pickup" ? PICKUP_SUGGESTIONS : DESTINATION_SUGGESTIONS;
  const matched = trimmed
    ? list.find(
        (loc) =>
          trimmed.toLowerCase().includes(loc.name.toLowerCase()) ||
          trimmed.toLowerCase().includes(loc.postcode.toLowerCase()),
      )
    : undefined;

  if (existingCoords) {
    const fallback = coordsFromPin({ x: existingCoords.x, y: existingCoords.y });
    const coords = {
      lat: existingCoords.lat,
      lng: existingCoords.lng,
      latNum: existingCoords.latNum ?? fallback.latNum,
      lngNum: existingCoords.lngNum ?? fallback.lngNum,
    };
    return {
      pin: { x: existingCoords.x, y: existingCoords.y },
      coords,
      info: matched
        ? {
            title: matched.name,
            address: `${matched.address}, Postcode: ${matched.postcode}`,
            fullValue: trimmed || `${matched.name}, ${matched.postcode}`,
            icon: matched.icon,
          }
        : {
            title: trimmed || (target === "pickup" ? "Selected Pickup" : "Selected Destination"),
            address: `Pinned coordinates: ${coords.lat}° N, ${coords.lng}° W`,
            fullValue: trimmed || `Map Pin (${coords.lat}° N, ${coords.lng}° W), Manchester`,
            icon: target === "pickup" ? "mapPin" : "planeTakeoff",
          },
    };
  }

  if (matched) {
    const pos = HUB_PIN_POSITIONS[matched.id] ?? { x: 50, y: 42 };
    return {
      pin: pos,
      coords: {
        lat: matched.lat.toFixed(4),
        lng: Math.abs(matched.lng).toFixed(4),
        latNum: matched.lat,
        lngNum: matched.lng,
      },
      info: {
        title: matched.name,
        address: `${matched.address}, Postcode: ${matched.postcode}`,
        fullValue: `${matched.name}, ${matched.postcode}`,
        icon: matched.icon,
      },
    };
  }

  const defaultPin = target === "pickup" ? { x: 62, y: 34 } : { x: 50, y: 42 };
  const coords = coordsFromPin(defaultPin);
  return {
    pin: defaultPin,
    coords,
    info: trimmed
      ? {
          title: trimmed,
          address: "Existing booking address",
          fullValue: trimmed,
          icon: target === "pickup" ? "mapPin" : "planeTakeoff",
        }
      : target === "pickup"
        ? {
            title: "Manchester Piccadilly Station",
            address: "Station Approach, Manchester, Postcode: M1 2PB",
            fullValue: "Manchester Piccadilly Station, M1 2PB",
            icon: "train",
          }
        : {
            title: "Manchester Airport Terminal 2",
            address: "Ringway, Manchester, Postcode: M90 4FP",
            fullValue: "Manchester Airport Terminal 2, M90 4FP",
            icon: "planeTakeoff",
          },
  };
}

function LocationRow({ loc, onSelect, dot }: { loc: MockLocation; onSelect: () => void; dot?: boolean }) {
  return (
    <button
      type="button"
      data-testid={`location-option-${loc.id}`}
      onClick={onSelect}
      className={`${CARD} flex w-full cursor-pointer items-center gap-3 px-3.5 py-3 text-left transition-shadow hover:shadow-md`}
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-[#e0edfd] text-[#0b5cad]">
        <Icon name={loc.icon} size={19} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-[14px] leading-5 font-semibold text-[#0b2341]">{loc.name}</span>
          {dot && <span className="size-1.5 shrink-0 rounded-full bg-[#0b5cad]" aria-hidden="true" />}
          {loc.tag && (
            <span className="shrink-0 rounded-md bg-[#dbeafe] px-1.5 py-0.5 text-[10px] font-semibold text-[#0b4a8b]">{loc.tag}</span>
          )}
        </span>
        <span className="block truncate text-[12.5px] leading-4 text-[#475569]">{loc.address}</span>
      </span>
      <span className="shrink-0 text-[#64748b]">
        <Icon name="chevronRight" size={18} />
      </span>
    </button>
  );
}

interface LocationPickerProps {
  target: LocationTarget;
  initialView?: LocationPickerView;
  currentAddress: string;
  currentCoords?: { x: number; y: number; lat: string; lng: string } | null;
  onSelect: (value: SelectedLocationValue) => void;
  onClose: () => void;
}

export default function LocationPicker({
  target,
  initialView = "search",
  currentAddress,
  currentCoords,
  onSelect,
  onClose,
}: LocationPickerProps) {
  const initial = useMemo(
    () => resolveInitialLocation(currentAddress, target, currentCoords),
    [currentAddress, target, currentCoords],
  );

  const [view, setView] = useState<LocationPickerView>(initialView);
  const [searchQuery, setSearchQuery] = useState("");
  const [pin, setPin] = useState<{ x: number; y: number }>(initial.pin);
  const [pinnedLocation, setPinnedLocation] = useState<PinInfo>(initial.info);
  const [zoomLevel, setZoomLevel] = useState<number>(1);

  const suggestions = target === "pickup" ? PICKUP_SUGGESTIONS : DESTINATION_SUGGESTIONS;
  const results = searchLocations(searchQuery, target);
  const recent = results.filter((l) => l.group === "recent");
  const hubs = results.filter((l) => l.group === "hub");
  const { lat, lng } = coordsFromPin(pin);

  function handleSelectFromList(loc: MockLocation) {
    const pos = HUB_PIN_POSITIONS[loc.id] ?? { x: 50, y: 42 };
    onSelect({
      address: `${loc.name}, ${loc.postcode}`,
      lat: loc.lat.toFixed(4),
      lng: Math.abs(loc.lng).toFixed(4),
      latNum: loc.lat,
      lngNum: loc.lng,
      x: pos.x,
      y: pos.y,
    });
  }

  function handleMapClick(clientX: number, clientY: number, rect: DOMRect) {
    const x = Math.min(94, Math.max(6, Math.round(((clientX - rect.left) / rect.width) * 100)));
    const y = Math.min(92, Math.max(8, Math.round(((clientY - rect.top) / rect.height) * 100)));
    const nextCoords = coordsFromPin({ x, y });
    setPin({ x, y });

    // Snap label if tapped close to a known Manchester hub, otherwise use descriptive map pin coordinates
    const nearby = suggestions.find((loc) => {
      const p = HUB_PIN_POSITIONS[loc.id];
      return p && Math.hypot(p.x - x, p.y - y) <= 7;
    });

    if (nearby) {
      setPinnedLocation({
        title: nearby.name,
        address: `${nearby.address}, Postcode: ${nearby.postcode}`,
        fullValue: `${nearby.name}, ${nearby.postcode}`,
        icon: nearby.icon,
      });
    } else {
      setPinnedLocation({
        title: `Map Pin (${nextCoords.lat}° N, ${nextCoords.lng}° W)`,
        address: `Greater Manchester · ${nextCoords.lat}° N, ${nextCoords.lng}° W`,
        fullValue: `Manchester (${nextCoords.lat}° N, ${nextCoords.lng}° W)`,
        icon: "mapPin",
      });
    }
  }

  function handleHubPinSelect(loc: MockLocation) {
    const pos = HUB_PIN_POSITIONS[loc.id] ?? { x: 50, y: 42 };
    setPin(pos);
    setPinnedLocation({
      title: loc.name,
      address: `${loc.address}, Postcode: ${loc.postcode}`,
      fullValue: `${loc.name}, ${loc.postcode}`,
      icon: loc.icon,
    });
  }

  if (view === "map") {
    return (
      <MobileFrame>
        <div className={`${FONT} relative flex min-h-[844px] flex-col bg-[#f4f6fd]`}>
          <AppBar title="Location Search" onBack={() => setView("search")} onCancel={onClose} />
          <main className="flex flex-1 flex-col gap-4 px-4 pt-3 pb-8 sm:px-5" data-testid="amend-map-view">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h1 className="text-[17px] leading-6 font-bold tracking-[0.3px] text-[#0b2341] uppercase">
                  Choose {target === "pickup" ? "pickup" : "destination"} on map
                </h1>
                <p className="text-[13.5px] text-[#334155]">Tap a marker or anywhere on the map to set pin position</p>
              </div>
              <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-[#cfe9fb] text-[#0b5cad]">
                <Icon name="mapPin" size={19} />
              </span>
            </div>

            <div
              role="application"
              data-testid="amend-map-canvas"
              aria-label="Interactive Manchester map. Click to move the pin."
              onClick={(e) => handleMapClick(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect())}
              className="relative h-[320px] cursor-crosshair overflow-hidden rounded-2xl bg-[#eef1f3] shadow-[0px_1px_3px_rgba(15,23,42,0.08)]"
            >
              <svg
                viewBox="0 0 360 340"
                className="absolute inset-0 size-full transition-transform duration-200"
                style={{ transform: `scale(${zoomLevel})` }}
                aria-hidden="true"
              >
                <path d="M0 10 Q70 0 120 40 T200 70 L190 0 L0 0Z" fill="#d6eadb" />
                <path d="M250 190 L360 170 L360 300 L270 310Z" fill="#d6eadb" />
                <path d="M0 280 Q90 240 180 262 T360 250 L360 272 Q270 282 180 290 T0 304Z" fill="#a7d8f5" />
                <path d="M70 0 L80 340 M250 0 L240 340 M0 120 L360 105 M140 120 L120 340" stroke="#c4ccd6" strokeWidth="6" fill="none" />
                <path d="M0 172 Q180 150 360 160" stroke="#f3c6c6" strokeWidth="12" fill="none" />
                <path d="M0 172 Q180 150 360 160" stroke="#5b9bd5" strokeWidth="2" strokeDasharray="8 6" fill="none" />
                <text x="16" y="135" fontSize="9" fill="#334155">Ringway Nature Park</text>
                <text x="180" y="88" fontSize="8.5" fontWeight="700" fill="#334155">MAN TERMINAL 2</text>
                <text x="262" y="150" fontSize="7.5" fontWeight="700" fill="#0b5cad">M56 J6 INTERCHANGE</text>
                <text x="250" y="230" fontSize="9" fill="#334155">Wilmslow Road</text>
              </svg>

              {/* Clickable hub markers */}
              {suggestions.slice(0, 4).map((loc) => {
                const pos = HUB_PIN_POSITIONS[loc.id];
                if (!pos) return null;
                return (
                  <button
                    key={loc.id}
                    type="button"
                    data-testid={`map-hub-marker-${loc.id}`}
                    title={loc.name}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleHubPinSelect(loc);
                    }}
                    style={{ left: `${pos.x}%`, top: `${pos.y}%`, transform: "translate(-50%, -50%)" }}
                    className="absolute flex size-7 cursor-pointer items-center justify-center rounded-full border-2 border-white bg-[#0b2341]/85 text-white shadow-sm hover:bg-[#0b5cad]"
                  >
                    <Icon name={loc.icon} size={13} />
                  </button>
                );
              })}

              <div className="absolute top-3 right-3 flex flex-col gap-2" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  aria-label="Zoom in"
                  onClick={() => setZoomLevel((z) => Math.min(1.3, Number((z + 0.15).toFixed(2))))}
                  className="flex size-10 cursor-pointer items-center justify-center rounded-lg bg-white text-[20px] text-[#0b2341] shadow-sm"
                >
                  +
                </button>
                <button
                  type="button"
                  aria-label="Zoom out"
                  onClick={() => setZoomLevel((z) => Math.max(1, Number((z - 0.15).toFixed(2))))}
                  className="flex size-10 cursor-pointer items-center justify-center rounded-lg bg-white text-[20px] text-[#0b2341] shadow-sm"
                >
                  −
                </button>
                <button
                  type="button"
                  aria-label="Centre on current location"
                  onClick={() => {
                    setPin(initial.pin);
                    setPinnedLocation(initial.info);
                    setZoomLevel(1);
                  }}
                  className="flex size-10 cursor-pointer items-center justify-center rounded-lg bg-white text-[#0b2341] shadow-sm"
                >
                  <Icon name="crosshair" size={18} />
                </button>
              </div>

              <div className="pointer-events-none absolute" style={{ left: `${pin.x}%`, top: `${pin.y}%`, transform: "translate(-50%, -100%)" }}>
                <div className="mb-1 flex -translate-x-1/4 items-center gap-1.5 rounded-lg bg-[#0b2341] px-2.5 py-1.5 text-[11.5px] whitespace-nowrap text-white shadow-md">
                  <span className="size-1.5 rounded-full bg-[#05c1fa]" />
                  <span className="font-semibold">Pin Position</span>
                  <span data-testid="amend-map-coords" className="text-white/80">
                    {lat}° N, {lng}° W
                  </span>
                </div>
                <div className="mx-auto flex size-9 items-center justify-center rounded-full bg-[#0b5cad] ring-4 ring-[#05c1fa]/30">
                  <span className="size-3.5 rounded-full bg-[#05c1fa]" />
                </div>
              </div>

              <span className="absolute bottom-3 left-3 flex items-center gap-1 rounded-md bg-[#dbeafe] px-2 py-1 text-[11.5px] text-[#0b2341]">
                <Icon name="crosshair" size={13} /> Tap to relocate
              </span>
              <span className="absolute right-3 bottom-3 rounded-md bg-white px-2 py-1 text-[11.5px] text-[#0b2341] shadow-sm">
                Map Area: 1km²
              </span>
            </div>

            <section className={`${CARD} p-4`}>
              <div className="flex items-center justify-between gap-2">
                <p className="text-[12px] font-medium tracking-[0.6px] text-[#475569]">SELECTED LOCATION</p>
                <span className="flex items-center gap-1 rounded-full bg-[#cfe9fb] px-2.5 py-0.5 text-[11.5px] font-medium text-[#0b4a8b]">
                  <span className="size-1.5 rounded-full bg-[#0b4a8b]" />
                  {target === "pickup" ? "Pickup / Set Point" : "Destination / Drop Point"}
                </span>
              </div>
              <div className="flex items-start gap-3 pt-2">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-[#e0edfd] text-[#0b5cad]">
                  <Icon name={pinnedLocation.icon} size={18} />
                </span>
                <div className="min-w-0">
                  <p data-testid="amend-map-selected-title" className="truncate text-[16px] leading-6 font-bold text-[#0b2341]">
                    {pinnedLocation.title}
                  </p>
                  <p className="text-[13px] leading-5 text-[#334155]">Address: {pinnedLocation.address}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setView("search")}
                className="mt-2 ml-auto flex cursor-pointer items-center gap-1 text-[13.5px] font-semibold text-[#0b5cad] hover:underline"
              >
                <Icon name="pencil" size={14} /> Edit Address or Search
              </button>
            </section>

            <button
              type="button"
              data-testid="confirm-map-location"
              onClick={() => {
                const matchedHub = suggestions.find((loc) => `${loc.name}, ${loc.postcode}` === pinnedLocation.fullValue);
                onSelect({
                  address: pinnedLocation.fullValue,
                  lat: matchedHub ? matchedHub.lat.toFixed(4) : lat,
                  lng: matchedHub ? Math.abs(matchedHub.lng).toFixed(4) : lng,
                  latNum: matchedHub ? matchedHub.lat : coordsFromPin(pin).latNum,
                  lngNum: matchedHub ? matchedHub.lng : coordsFromPin(pin).lngNum,
                  x: pin.x,
                  y: pin.y,
                });
              }}
              className="flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#65b3fc] text-[16px] font-semibold text-white shadow-[0px_4px_10px_rgba(101,179,252,0.35)] hover:bg-[#3f84c4]"
            >
              <Icon name="badgeCheck" size={18} /> Confirm Location
            </button>
            <button
              type="button"
              onClick={() => setView("search")}
              className="mx-auto flex cursor-pointer items-center gap-1 text-[14px] font-medium text-[#334155] hover:underline"
            >
              <Icon name="chevronLeft" size={16} /> Back to Location Search
            </button>
          </main>
        </div>
      </MobileFrame>
    );
  }

  return (
    <MobileFrame>
      <div className={`${FONT} relative flex min-h-[844px] flex-col bg-[#f4f6fd]`}>
        <AppBar title="Location Search" onBack={onClose} onCancel={onClose} />
        <main className="flex flex-1 flex-col gap-4 px-4 pt-3 pb-8 sm:px-5" data-testid="amend-location-search-view">
          {target === "destination" && (
            <img src={destinationHero} alt="Smart Route — Where are you heading?" className="h-[116px] w-full rounded-2xl object-cover" />
          )}
          <div>
            <h1 className="text-[20px] leading-7 font-bold text-[#0b2341]">
              {target === "pickup" ? "Select Pickup Location" : "Select Destination"}
            </h1>
            <p className="pt-0.5 text-[13.5px] leading-5 text-[#475569]">
              Choose a suggested location, search by address or postcode, or set a pin on the map.
            </p>
          </div>

          <div className={`${CARD} flex h-12 items-center gap-2.5 px-3.5`}>
            <span className="text-[#475569]">
              <Icon name="search" size={19} />
            </span>
            <label htmlFor="amend-loc-search" className="sr-only">
              Search location
            </label>
            <input
              id="amend-loc-search"
              data-testid="amend-location-search-input"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={target === "pickup" ? "Search pickup location, postcode or address" : "Search destination, postcode or airport..."}
              autoFocus
              autoComplete="off"
              className="h-full min-w-0 flex-1 bg-transparent text-[14px] text-[#0f172a] outline-none placeholder:text-[#64748b]"
            />
            {searchQuery && (
              <button type="button" onClick={() => setSearchQuery("")} aria-label="Clear search" className="cursor-pointer text-[#64748b]">
                <Icon name="xCircle" size={18} />
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              data-testid="open-map-picker-btn"
              onClick={() => setView("map")}
              className={`${CARD} flex h-12 cursor-pointer items-center justify-center gap-2 text-[14px] font-semibold text-[#0b2341] hover:bg-[#fbfdff]`}
            >
              <Icon name="mapPin" size={17} /> Set on Map
            </button>
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className={`${CARD} flex h-12 cursor-pointer items-center justify-center gap-2 text-[14px] font-semibold text-[#0b2341] hover:bg-[#fbfdff]`}
            >
              <Icon name="bookmark" size={17} /> Saved Places
            </button>
          </div>

          {recent.length > 0 && (
            <section className="flex flex-col gap-2.5">
              <h2 className="text-[12.5px] font-bold tracking-[0.7px] text-[#0b2341] uppercase">
                Recent &amp; Saved {target === "pickup" ? "Pickups" : "Destinations"}
              </h2>
              {recent.map((loc) => (
                <LocationRow key={loc.id} loc={loc} onSelect={() => handleSelectFromList(loc)} />
              ))}
            </section>
          )}

          {hubs.length > 0 && (
            <section className="flex flex-col gap-2.5 pt-1">
              <h2 className="text-[12.5px] font-bold tracking-[0.7px] text-[#0b2341] uppercase">Suggested Hubs</h2>
              {hubs.map((loc) => (
                <LocationRow key={loc.id} loc={loc} onSelect={() => handleSelectFromList(loc)} />
              ))}
            </section>
          )}

          {results.length === 0 && (
            <p className="py-6 text-center text-[13px] text-[#475569]">
              No locations match “{searchQuery}”. Try a postcode or use Set on Map.
            </p>
          )}

          <button
            type="button"
            onClick={onClose}
            className="mx-auto flex cursor-pointer items-center gap-1.5 pt-2 text-[14px] font-semibold text-[#0b5cad] hover:underline"
          >
            <Icon name="arrowLeft" size={16} /> Back to Amend Booking
          </button>
        </main>
      </div>
    </MobileFrame>
  );
}
