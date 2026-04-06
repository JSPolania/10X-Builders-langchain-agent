import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flightPricesTool } from "../src/agent/tools/flightPrices.js";

describe("flightPricesTool", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    process.env.OPENROUTER_API_KEY = "test-openrouter";
    process.env.SERPAPI_API_KEY = "test-serpapi";
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("resume opciones cuando SerpApi responde con éxito", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        search_metadata: { status: "Success" },
        price_insights: {
          lowest_price: 400,
          price_level: "typical",
          typical_price_range: [350, 450],
        },
        best_flights: [
          {
            price: 420,
            total_duration: 500,
            flights: [
              {
                airline: "IB",
                departure_airport: { id: "BOG", time: "2026-06-01 08:00" },
                arrival_airport: { id: "MAD", time: "2026-06-01 22:00" },
              },
            ],
          },
        ],
      }),
    }) as unknown as typeof fetch;

    const result = await flightPricesTool.invoke({
      departure_id: "bog",
      arrival_id: "mad",
      outbound_date: "2026-06-01",
    });

    expect(result).toContain("420 USD");
    expect(result).toContain("Indicador de precio");
    expect(result).toContain("8h 20m");
    expect(globalThis.fetch).toHaveBeenCalled();
    const url = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
    expect(url).toContain("engine=google_flights");
    expect(url).toContain("departure_id=BOG");
    expect(url).toContain("arrival_id=MAD");
  });

  it("indica si falta SERPAPI_API_KEY", async () => {
    delete process.env.SERPAPI_API_KEY;

    const result = await flightPricesTool.invoke({
      departure_id: "BOG",
      arrival_id: "MAD",
      outbound_date: "2026-06-01",
    });

    expect(result).toContain("SERPAPI_API_KEY");
  });

  it("devuelve mensaje si la búsqueda no es exitosa", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        search_metadata: { status: "Error" },
        error: "Invalid API key",
      }),
    }) as unknown as typeof fetch;

    const result = await flightPricesTool.invoke({
      departure_id: "BOG",
      arrival_id: "MAD",
      outbound_date: "2026-06-01",
    });

    expect(result).toMatch(/no tuvo éxito|Error de SerpApi/);
  });
});
