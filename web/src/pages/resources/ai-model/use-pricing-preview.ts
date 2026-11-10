import { useCallback, useState } from 'react';
import type { JsonObject } from '@/lib/api-types';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { parseOptionalInteger, sampleUsage } from './form-mapping';
import type { AiModelFormValues } from './schema';
import { usePricingSamples, type PricingSamplesState } from './use-pricing-samples';

export interface PreviewVariable {
  name?: string;
  value?: number | string;
  unit?: string;
  [key: string]: unknown;
}

export interface PreviewResult {
  cost?: number;
  tier?: string;
  holiday?: boolean;
  workday?: boolean;
  time?: string;
  weekday?: number | string;
  variables?: PreviewVariable[] | Record<string, unknown>;
  warnings?: string[];
  usage?: JsonObject;
}

export interface PreviewError {
  message: string;
  index?: number;
  length?: number;
}

export interface PricingPreviewState extends PricingSamplesState {
  result: PreviewResult | null;
  error: PreviewError | null;
  loading: boolean;
  run: () => Promise<void>;
  clear: () => void;
}

function previewError(error: unknown): PreviewError {
  const message = errorMessage(error);
  if (!(error instanceof ApiError) || !error.data || typeof error.data !== 'object') {
    return { message };
  }
  const body = (error.data as Record<string, unknown>).error;
  if (!body || typeof body !== 'object') return { message };
  const record = body as Record<string, unknown>;
  return {
    message,
    index: typeof record.index === 'number' ? record.index : undefined,
    length: typeof record.length === 'number' ? record.length : undefined,
  };
}

function unitSamples(unit: string, unitSize: number): JsonObject {
  const sample = sampleUsage(unit, unitSize);
  const samples: JsonObject = { requests: sample.requests };
  if (unit === 'characters') samples.characters = sample.units;
  if (unit === 'audio_seconds') samples.audioSeconds = sample.units;
  if (unit === 'images') samples.images = sample.units;
  if (unit === 'video_seconds') samples.videoSeconds = sample.units;
  samples.units = sample.units;
  return samples;
}

export function usePricingPreview(values: AiModelFormValues): PricingPreviewState {
  const samples = usePricingSamples(values);
  const [result, setResult] = useState<PreviewResult | null>(null);
  const [error, setError] = useState<PreviewError | null>(null);
  const [loading, setLoading] = useState(false);

  const clear = useCallback(() => {
    setResult(null);
    setError(null);
  }, []);

  const run = useCallback(async () => {
    const expression = values.pricingExpression.trim();
    if (!expression) {
      setError({ message: '请先填写计费表达式' });
      setResult(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const usage: JsonObject = {
        input: parseOptionalInteger(samples.sampleInput, 0),
        output: parseOptionalInteger(samples.sampleOutput, 0),
        cacheRead: 0,
        cacheWrite: 0,
        ...unitSamples(values.pricingUnit, samples.unitSize),
      };
      const response = (await api.previewAiPricing({
        expression,
        usage,
        time: samples.time,
      })) as unknown as PreviewResult;
      setResult(response);
    } catch (caught) {
      setResult(null);
      setError(previewError(caught));
    } finally {
      setLoading(false);
    }
  }, [samples, values.pricingExpression, values.pricingUnit]);

  return {
    ...samples,
    result,
    error,
    loading,
    run,
    clear,
  };
}
