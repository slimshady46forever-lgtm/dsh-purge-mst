# Inspector's Cordis tree snapshot exceeded limit

Some Inspector builds are pruned by payload size, but are measured together with topic, timestamp, etc. when writing state. When the tree approaches the byte limit, writes may still exceed the limit even if the pruning is successful.

The host and render side each reserve 1 KiB for the recording shell. If the Cordis tree is still pushed back due to state overrun, the buffer retains the previous frame and the next update can still be published. Limit exceedances, collector errors, serialization errors, and listener exceptions for other topics continue to be reported according to the host's original semantics. The implementation only matches the over-limit branch after rollback and does not wrap the entire release callback.

Returns test methods for the implementation of the buffer zone, covering normal entry, retention of old values after exceeding limits, withdrawal when no old values, and other topic excess and unusual transmission. Can run `node --test test/inspector-budget.test.mjs`.
