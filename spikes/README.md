# Spikes (S1-S5)

Throwaway probes from the first hours of the hackathon (spec section 9). Each folder has `NOTES.md` with the result, IDs and what production code must do.

They are not production code: S1 and S2 sign with real agent keys and deliberately bypass the signer policy and the USDC peg guard to measure the raw network path. Loading agent keys therefore requires `SPIKE_ARM_SIGNING=1`; production signing lives only in `packages/` behind the policy. Nothing in `packages/` imports from here.
