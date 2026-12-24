### Fixed

- A side question now waits for a free model slot when other generation work is busy, for up to 20 seconds. It also tells the agent whether a turn is still running and when it started. Before, a side question failed at once and said that too many side questions were running.
