import { tool } from '@langchain/core/tools';
import { z } from 'zod';
import { getEnv } from '../../config/env.js';

const dateRegex = /^\d{4}-\d{2}-\d{2}$/;

const flightSearchSchema = z
  .object({
    departure_id: z
      .string()
      .min(3)
      .max(3)
      .describe('Código IATA del aeropuerto de origen (3 letras), ej. BOG'),
    arrival_id: z
      .string()
      .min(3)
      .max(3)
      .describe('Código IATA del aeropuerto de destino (3 letras), ej. MAD'),
    outbound_date: z
      .string()
      .regex(dateRegex, 'Formato YYYY-MM-DD')
      .describe('Fecha de salida en formato YYYY-MM-DD'),
    trip_type: z
      .enum(['one_way', 'round_trip'])
      .default('one_way')
      .describe('one_way = solo ida; round_trip = ida y vuelta'),
    return_date: z
      .string()
      .regex(dateRegex, 'Formato YYYY-MM-DD')
      .optional()
      .describe('Fecha de regreso (YYYY-MM-DD). Obligatoria si trip_type es round_trip.'),
    currency: z.string().default('USD').describe('Código de moneda ISO, ej. USD o COP'),
    gl: z.string().default('co').describe('Código de país Google (gl), ej. co, us'),
    hl: z.string().default('es').describe('Idioma de la búsqueda (hl), ej. es, en'),
  })
  .superRefine((data, ctx) => {
    if (data.trip_type === 'round_trip' && !data.return_date) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'return_date es obligatoria cuando trip_type es round_trip',
        path: ['return_date'],
      });
    }
  });

type SerpFlightLeg = {
  airline?: string;
  departure_airport?: { id?: string; time?: string; name?: string };
  arrival_airport?: { id?: string; time?: string; name?: string };
};

type SerpFlightOption = {
  price?: number;
  total_duration?: number;
  flights?: SerpFlightLeg[];
  layovers?: { duration?: number; name?: string }[];
};

type SerpFlightsResponse = {
  search_metadata?: { status?: string };
  error?: string;
  best_flights?: SerpFlightOption[];
  other_flights?: SerpFlightOption[];
  price_insights?: { lowest_price?: number; price_level?: string; typical_price_range?: number[] };
};

function formatDurationMinutes(minutes: number | undefined): string {
  if (minutes === undefined || Number.isNaN(minutes)) return '?';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}h ${m}m`;
}

function summarizeOption(opt: SerpFlightOption, index: number, currency: string): string {
  const legs = opt.flights ?? [];
  const airlines = [...new Set(legs.map((l) => l.airline).filter(Boolean))];
  const stops = Math.max(0, legs.length - 1);
  const first = legs[0];
  const last = legs[legs.length - 1];
  const dep = first?.departure_airport?.time ?? first?.departure_airport?.id ?? '';
  const arr = last?.arrival_airport?.time ?? last?.arrival_airport?.id ?? '';
  const price = opt.price !== undefined ? `${opt.price} ${currency}` : 'precio N/D';
  return (
    `${index + 1}) ${price} | ${formatDurationMinutes(opt.total_duration)} | ` +
    `${stops} escala(s) | ${airlines.join(', ') || 'N/D'} | salida ${dep} → llegada ${arr}`
  );
}

function buildSummary(data: SerpFlightsResponse, currency: string): string {
  const lines: string[] = [];
  const insights = data.price_insights;
  if (insights?.lowest_price !== undefined) {
    lines.push(
      `Indicador de precio: desde ~${insights.lowest_price} ${currency}` +
        (insights.price_level ? ` (nivel: ${insights.price_level})` : ''),
    );
    if (insights.typical_price_range?.length === 2) {
      lines.push(
        `Rango típico aproximado: ${insights.typical_price_range[0]}–${insights.typical_price_range[1]} ${currency}`,
      );
    }
  }

  const combined = [...(data.best_flights ?? []), ...(data.other_flights ?? [])].slice(0, 5);
  if (combined.length === 0) {
    lines.push('No se encontraron vuelos para estos parámetros.');
    return lines.join('\n');
  }

  lines.push('Opciones (máx. 5):');
  combined.forEach((opt, i) => lines.push(summarizeOption(opt, i, currency)));

  return lines.join('\n');
}

export const flightPricesTool = tool(
  async ({
    departure_id,
    arrival_id,
    outbound_date,
    trip_type,
    return_date,
    currency,
    gl,
    hl,
  }) => {
    const env = getEnv();
    const apiKey = env.SERPAPI_API_KEY?.trim();
    if (!apiKey) {
      return 'Falta SERPAPI_API_KEY en env.local. Obtén una clave en https://serpapi.com/ y configúrala.';
    }

    const from = departure_id.toUpperCase();
    const to = arrival_id.toUpperCase();
    const typeParam = trip_type === 'round_trip' ? '1' : '2';

    const params = new URLSearchParams({
      engine: 'google_flights',
      api_key: apiKey,
      departure_id: from,
      arrival_id: to,
      outbound_date,
      type: typeParam,
      currency,
      gl,
      hl,
    });
    if (trip_type === 'round_trip' && return_date) {
      params.set('return_date', return_date);
    }

    let response: Response;
    try {
      response = await fetch(`https://serpapi.com/search?${params.toString()}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return `Error de red al consultar vuelos: ${msg}`;
    }

    let body: SerpFlightsResponse;
    try {
      body = (await response.json()) as SerpFlightsResponse;
    } catch {
      return 'La API devolvió una respuesta que no es JSON válido.';
    }

    if (!response.ok) {
      return `Error HTTP ${response.status} al consultar SerpApi.`;
    }

    const status = body.search_metadata?.status;
    if (status && status !== 'Success') {
      const err = body.error ?? status;
      return `La búsqueda no tuvo éxito: ${err}`;
    }

    if (body.error) {
      return `Error de SerpApi: ${body.error}`;
    }

    return buildSummary(body, currency);
  },
  {
    name: 'search_flights',
    description:
      'Busca precios e itinerarios de vuelos (Google Flights vía SerpApi). Usa códigos IATA de aeropuerto y fechas YYYY-MM-DD. Para ida y vuelta indica trip_type round_trip y return_date.',
    schema: flightSearchSchema,
  },
);
