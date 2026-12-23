# Performance suite (dev tooling, not published)

Compares built copies of the package on the same machine, interleaved, so machine load hits both sides alike.

    node scripts/perf/headless.mjs --dist A=/path/baseline/dist --dist B=dist --shapes 5000 --rounds 4   (add --shard 1/3 for big sizes)
    node scripts/perf/browser.mjs  --dist A=/path/baseline/dist --dist B=dist --browser chromium --shapes 10000
    node scripts/perf/server.mjs   --dist A=/path/baseline/dist --dist B=dist
    node scripts/perf/size.mjs     --dist A=/path/baseline/dist --dist B=dist

Every script takes `--json file`. Wall time is what users feel; CPU time is what stays comparable on a busy machine.
A difference inside the reported spread is "no change". Always pass an untouched 3.0.1 build as A.
