// FILE: src/lib/travel.ts
// Builds pre-filled links for flights, buses and Uber rides. Rafiq never books or pays; the user finishes in the provider's app.

import { geocodeRegion } from "./places";

// A button to show the user: a label and where it goes.
export type TravelLink = { label: string; url: string };

// Shorthand: makes text safe to put inside a URL.
const enc = encodeURIComponent;

/**
 * Honest scope: Rafiq doesn't book or pay for travel. It builds pre-filled links so the user
 * only has to tap, pick, and pay in the provider's own app. (Real flight booking would need a
 * partner API such as Duffel; Uber's booking API needs Uber's approval.)
 */
export async function travelLinks(input: {
  kind: "flight" | "bus" | "ride";
  from?: string;
  to: string;
  date?: string;
}): Promise<{ links: TravelLink[]; note: string }> {
  const { kind, from, to, date } = input;

  // Flights: a Google Flights search that already contains where, to where and the date.
  if (kind === "flight") {
    const q = `Flights ${from ? `from ${from} ` : ""}to ${to}${date ? ` on ${date}` : ""}`;
    return {
      links: [{ label: "Google Flights (compare all airlines)", url: `https://www.google.com/travel/flights?q=${enc(q)}` }],
      note: "Opens a pre-filled search. The user picks a flight and pays on the airline/agent site.",
    };
  }

  // Buses: no operator offers pre-filled links, so give a Google search plus the main operators' sites.
  if (kind === "bus") {
    const q = `bus ${from ? `from ${from} ` : ""}to ${to}${date ? ` ${date}` : ""}`;
    return {
      links: [
        { label: "Search buses", url: `https://www.google.com/search?q=${enc(q)}` },
        { label: "Intercape", url: "https://www.intercape.co.za/" },
        { label: "Greyhound", url: "https://www.greyhound.co.za/" },
        { label: "FlixBus", url: "https://www.flixbus.co.za/" },
      ],
      note: "Bus operators don't offer pre-filled links, so these are search/home pages. The user books on the operator's site.",
    };
  }

  // Rides: collect the links to show. The Uber link needs the destination's coordinates so it opens with the drop-off already set.
  const links: TravelLink[] = [];
  // Look up the destination's coordinates; if that fails, silently fall back to the Maps link below.
  try {
    const g = await geocodeRegion(to);
    if (g) {
      links.push({
        label: "Uber (destination pre-filled, pickup = current location)",
        url: `https://m.uber.com/ul/?action=setPref&pickup=my_location&dropoff[latitude]=${g.lat}&dropoff[longitude]=${g.lon}&dropoff[nickname]=${enc(to)}`,
      });
    }
  } catch {
    // fall through to the maps link
  }
  // Always include a Google Maps directions link as a fallback (and for people who prefer another ride app).
  links.push({
    label: "Google Maps directions",
    url: `https://www.google.com/maps/dir/?api=1&destination=${enc(to)}`,
  });
  return {
    links,
    note: "The user taps the link, confirms the fare, and requests the ride in the Uber app. Rafiq can't request rides itself.",
  };
}
