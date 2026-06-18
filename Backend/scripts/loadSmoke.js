import 'dotenv/config';
import { performance } from 'node:perf_hooks';

const target = process.env.LOAD_TARGET || `http://localhost:${process.env.PORT || 3003}`;
const rounds = Number(process.env.LOAD_ROUNDS || 20);

async function main() {
    const latencies = [];
    for (let i = 0; i < rounds; i++) {
        const start = performance.now();
        try {
            const res = await fetch(`${target}/health`);
            await res.json().catch(() => ({}));
            const dur = performance.now() - start;
            latencies.push(dur);
        } catch (err) {
            console.error(`Request ${i + 1} failed`, err.message);
        }
    }
    if (!latencies.length) {
        console.error("No successful responses recorded");
        return;
    }
    const avg = latencies.reduce((a, b) => a + b, 0) / latencies.length;
    const p95 = percentile(latencies, 95).toFixed(2);
    const max = Math.max(...latencies).toFixed(2);
    const min = Math.min(...latencies).toFixed(2);
    console.log(JSON.stringify({ target, rounds, min, max, avg: avg.toFixed(2), p95 }, null, 2));
}

function percentile(values, percentileRank) {
    const sorted = [...values].sort((a, b) => a - b);
    const index = Math.ceil((percentileRank / 100) * sorted.length) - 1;
    return sorted[Math.max(0, index)];
}

main();
