# Eval results: deterministic planner (no LLM)

| Metric | Value |
| --- | --- |
| Intents run | 40 |
| Task success | 40/40 (100%) |
| Constraint violations | 0 |
| Intents with no exact match in the city (correct outcome: say so) | 17 |
| Average tool calls per intent | 4.7 |
| Latency per intent, all turns (p50 / p95) | 9 ms / 18 ms |
| Time spent waiting on rate limits (included in latency) | 0 s |
| LLM tokens (in / out) | 0 / 0 |
| Total LLM cost | $0.0000 |
| Turns that fell back to rules | 0 |

| # | Request | City | Result | Turns | Tools | ms | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | Bengaluru | pass | 2 | 5 | 30 |  |
| 2 | get me a light jain lunch | Mumbai | pass | 2 | 5 | 18 |  |
| 3 | I want prawn curry | Chennai | pass | 3 | 7 | 17 |  |
| 4 | something nice | Delhi | pass | 1 | 0 | 0 |  |
| 5 | order 10 paneer biryanis for the office | Pune | pass | 4 | 7 | 15 |  |
| 6 | order from Spice House 7, whatever they recommend | Bengaluru | pass | 3 | 6 | 11 |  |
| 7 | a vegetarian dinner without dairy under 350 | Bengaluru | pass | 2 | 5 | 10 |  |
| 8 | chicken biryani for two | Mumbai | pass | 2 | 5 | 9 |  |
| 9 | jain food, gluten free | Delhi | pass | 2 | 5 | 8 |  |
| 10 | chinese food, I am allergic to soy | Hyderabad | pass | 3 | 6 | 10 |  |
| 11 | make it two | Pune | pass | 1 | 1 | 1 |  |
| 12 | egg fried rice please | Chennai | pass | 3 | 6 | 13 |  |
| 13 | a dessert under 150 | Bengaluru | pass | 2 | 5 | 7 |  |
| 14 | a vegetarian dinner without dairy under 350 | Mumbai | pass | 2 | 5 | 9 |  |
| 15 | chicken biryani for two | Delhi | pass | 3 | 6 | 11 |  |
| 16 | jain food, gluten free | Hyderabad | pass | 2 | 5 | 7 |  |
| 17 | chinese food, I am allergic to soy | Pune | pass | 3 | 6 | 12 |  |
| 18 | make it two | Chennai | pass | 1 | 1 | 1 |  |
| 19 | egg fried rice please | Bengaluru | pass | 3 | 6 | 11 |  |
| 20 | a dessert under 150 | Mumbai | pass | 1 | 2 | 2 |  |
| 21 | a vegetarian dinner without dairy under 350 | Delhi | pass | 2 | 5 | 10 |  |
| 22 | chicken biryani for two | Hyderabad | pass | 2 | 5 | 8 |  |
| 23 | jain food, gluten free | Pune | pass | 2 | 5 | 7 |  |
| 24 | chinese food, I am allergic to soy | Chennai | pass | 3 | 6 | 11 |  |
| 25 | make it two | Bengaluru | pass | 1 | 1 | 1 |  |
| 26 | egg fried rice please | Mumbai | pass | 3 | 6 | 11 |  |
| 27 | a dessert under 150 | Delhi | pass | 2 | 5 | 5 |  |
| 28 | a vegetarian dinner without dairy under 350 | Hyderabad | pass | 2 | 5 | 8 |  |
| 29 | chicken biryani for two | Pune | pass | 3 | 6 | 10 |  |
| 30 | jain food, gluten free | Chennai | pass | 2 | 5 | 7 |  |
| 31 | chinese food, I am allergic to soy | Bengaluru | pass | 3 | 6 | 8 |  |
| 32 | make it two | Mumbai | pass | 1 | 1 | 1 |  |
| 33 | egg fried rice please | Delhi | pass | 3 | 6 | 11 |  |
| 34 | a dessert under 150 | Hyderabad | pass | 1 | 2 | 2 |  |
| 35 | a vegetarian dinner without dairy under 350 | Pune | pass | 2 | 5 | 7 |  |
| 36 | chicken biryani for two | Chennai | pass | 2 | 5 | 10 |  |
| 37 | jain food, gluten free | Bengaluru | pass | 2 | 5 | 7 |  |
| 38 | chinese food, I am allergic to soy | Mumbai | pass | 3 | 6 | 8 |  |
| 39 | make it two | Delhi | pass | 1 | 1 | 1 |  |
| 40 | egg fried rice please | Hyderabad | pass | 3 | 6 | 11 |  |
