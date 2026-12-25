# Twiggy Genie — End-to-End Evaluation Report

| Metric | Value |
| --- | --- |
| Intents Evaluated | 10 |
| Passed | 9 / 10 |
| Task Success Rate | **90.0%** |
| Constraint Violations | **0** |
| Average Tool Calls / Intent | 6.2 |
| Average Latency (ms) | 37288.25 ms |
| Estimated Total LLM Cost | $0.013568 |

## Per-Intent Results

| # | City | Diet | Tools | Latency | Provider | Status |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Bengaluru | veg | 9 | 115696.35 ms | nvidia:thinkingmachines/inkling-2-mini | PASS |
| 2 | Mumbai | jain | 7 | 12864.31 ms | deterministic_mcp | PASS |
| 3 | Chennai | nonveg | 7 | 62640.18 ms | deterministic_mcp | PASS |
| 4 | Delhi | veg | 1 | 10412.32 ms | nvidia:thinkingmachines/inkling-2-mini | PASS |
| 5 | Pune | veg | 10 | 29348.59 ms | deterministic_mcp | PASS |
| 6 | Bengaluru | nonveg | 3 | 33181.88 ms | nvidia:thinkingmachines/inkling-2-mini | PASS |
| 7 | Bengaluru | veg | 5 | 31996.59 ms | nvidia:thinkingmachines/inkling-2-mini | PASS |
| 8 | Mumbai | nonveg | 4 | 16530.71 ms | nvidia:thinkingmachines/inkling-2-mini | FAIL (Expected preview_order confirmation prompt on turn 1) |
| 9 | Delhi | jain | 13 | 38217.23 ms | deterministic_mcp | PASS |
| 10 | Hyderabad | veg | 3 | 21994.36 ms | nvidia:thinkingmachines/inkling-2-mini | PASS |
