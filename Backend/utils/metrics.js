class Metrics {
    constructor() {
        this.totalRequests = 0;
        this.startTime = Date.now();
        this.totalDurationMs = 0;
        this.latencySamples = [];
        this.maxGlobalSamples = Math.max(100, Number(process.env.METRICS_GLOBAL_SAMPLE_SIZE || 2000));
        this.maxEndpointSamples = Math.max(50, Number(process.env.METRICS_ENDPOINT_SAMPLE_SIZE || 500));
        this.endpointLatency = new Map();
    }

    incrementRequests() {
        this.totalRequests += 1;
    }

    observeRequest({ method = "GET", path = "/", statusCode = 200, durationMs = 0 }) {
        const safeDuration = Math.max(0, Number(durationMs) || 0);
        const key = `${String(method).toUpperCase()} ${String(path || "/")}`;

        this.incrementRequests();
        this.totalDurationMs += safeDuration;

        this.latencySamples.push(safeDuration);
        if (this.latencySamples.length > this.maxGlobalSamples) {
            this.latencySamples.shift();
        }

        const row = this.endpointLatency.get(key) || {
            count: 0,
            status2xx: 0,
            status4xx: 0,
            status5xx: 0,
            totalDurationMs: 0,
            samples: [],
        };

        row.count += 1;
        row.totalDurationMs += safeDuration;
        if (statusCode >= 500) row.status5xx += 1;
        else if (statusCode >= 400) row.status4xx += 1;
        else row.status2xx += 1;

        row.samples.push(safeDuration);
        if (row.samples.length > this.maxEndpointSamples) {
            row.samples.shift();
        }

        this.endpointLatency.set(key, row);
    }

    percentile(samples, p) {
        if (!samples.length) return 0;
        const sorted = [...samples].sort((a, b) => a - b);
        const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
        return Number(sorted[idx].toFixed(2));
    }

    summarizeLatency(samples, totalDurationMs, count) {
        return {
            count,
            avgMs: count ? Number((totalDurationMs / count).toFixed(2)) : 0,
            p50Ms: this.percentile(samples, 50),
            p95Ms: this.percentile(samples, 95),
        };
    }

    snapshot() {
        const uptimeSeconds = (Date.now() - this.startTime) / 1000;
        const endpoints = Array.from(this.endpointLatency.entries())
            .map(([route, row]) => ({
                route,
                count: row.count,
                status2xx: row.status2xx,
                status4xx: row.status4xx,
                status5xx: row.status5xx,
                avgMs: row.count ? Number((row.totalDurationMs / row.count).toFixed(2)) : 0,
                p50Ms: this.percentile(row.samples, 50),
                p95Ms: this.percentile(row.samples, 95),
            }))
            .sort((a, b) => b.count - a.count)
            .slice(0, Math.max(5, Number(process.env.METRICS_TOP_ENDPOINTS || 20)));

        return {
            totalRequests: this.totalRequests,
            uptimeSeconds,
            latency: this.summarizeLatency(this.latencySamples, this.totalDurationMs, this.totalRequests),
            endpoints,
        };
    }
}

export const metrics = new Metrics();
