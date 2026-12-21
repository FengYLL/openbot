### Changed

- The NorbiAI review now tells Opus 5.5 to read the callers, states and contracts of each changed unit before it decides. Before, it told the model to use no tools by default, and Opus found 3 of the 20 benchmark bugs. Now it finds 9.

### Fixed

- The NorbiAI review benchmark now gives each broken case as a small pull request that adds only the code unit with the bug. Before, the whole target file came in as a new file, which is not how a real pull request looks.
- The fixed case of the NorbiAI review benchmark now contains all files of the real fix. Before, it left out the other files of the fix, so a correct review could block a caller that the fix had updated.
