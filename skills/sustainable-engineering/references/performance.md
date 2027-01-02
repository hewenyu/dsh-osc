# Performance from first principles

Optimize a user-visible path or a demonstrated scaling problem. Keep a cold correctness fix simple. Never turn a guess about performance into permanent complexity.

## Establish a physical budget

Write down the result that must remain identical and the work that cannot be avoided. Measure the same machine, runtime, data distribution, concurrency and build settings for each candidate.

| Resource | Estimate | Check against reality |
|---|---|---|
| Memory or storage | Necessary bytes read and written divided by measured sustainable bytes per second | Separate hot memory from storage, random access from streaming, useful bytes from copies. |
| CPU | Necessary operations divided by sustained operations per cycle, frequency and effective parallel cores | Account for serial dependencies, vector width, allocations, contention and core type. Do not multiply single-thread results by the machine's core count. |
| Network | Serialized round trips times measured latency, plus transfer time | Identify which requests can overlap and which require a preceding result. |
| Rendering | 1,000 ms divided by refresh rate, less other work | At 120 Hz the whole frame gets 8.33 ms. Inspect missed frames and tail latency, not just mean throughput. |

For overlapped stages use the maximum of independent lower bounds; add serial stages. State what is measured, what is estimated, and what is unknown. A hardware peak is an optimistic bound, never an observed application result.

## Remove work, then measure again

1. Pin representative data, a small case, a scaling series and a worst-case shape. Capture correctness output and end-to-end time before editing. Include startup when the caller pays for it. Measure the kernel separately when startup dominates.
2. Profile before choosing a fix. Count visits, copies, syscalls and synchronization. For example, reading every section for each heading costs quadratic work. A single pass over disjoint spans plus prefix differences gives constant-time range totals without stale cross-run state.
3. Compare designs. Remove repeated parsing, redundant scans and unnecessary serialization before adding threads. Test batch size and locality on the actual hardware. Check memory growth, cancellation, deterministic ordering and error behavior under load.
4. Interleave baseline and candidates, include warmup where appropriate, report sample count, median and variation. Use enough samples for any percentile claimed. Verify full output equivalence or explicitly specify the intended contract change. Reject wins within noise, hidden regressions and harder code that does not pay for itself.
5. Name the remaining bottleneck and the gap from the estimated bound. Iterate while a measured bottleneck is material. Keep safety deadlines and resource protection separate from throughput claims. Do not mask regressions with retries, caches, truncation, relaxed budgets or increased timeouts.

For Go, run a focused benchmark with `-benchmem` and inspect CPU and allocation profiles. For TypeScript, benchmark the shipped runtime and profile the actual workload, including event-loop stalls. For a UI, use a device trace at the target refresh rate. Keep timing thresholds off noisy shared CI unless calibrated there; enforce output, work counts or growth properties deterministically where possible.
