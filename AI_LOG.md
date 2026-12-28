| Used AI for                                | What it got wrong                                                                 | What I changed                                       |
| ------------------------------------------ | --------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Choosing the problem and planning (Claude) | Suggested Python first, though JavaScript is my main language                     | Switched to JavaScript                               |
| Cleaning rules (Antigravity)               | Proposed rejecting all rows after death and merging units without checking values | Kept certificate rows; checked values first          |
| Cleaning code (Antigravity)                | Removed 93 medication and 16 observation rows as false duplicates                 | Match duplicates on raw rows before dropping columns |
| Privacy test (Antigravity)                 | First database scan was too slow and had to be stopped                            | Used a faster scan                                   |
