# Protected mobile relay channel

The Noise state machine, public test vectors and protected-record codec come from
[getpaseo/paseo, packages/relay/src](https://github.com/getpaseo/paseo/tree/1c479d7b3d651004279abf653c37453a9792f3c3/packages/relay/src),
commit `1c479d7b3d651004279abf653c37453a9792f3c3`, Apache-2.0. The original license is in LICENSE.
The files under `src/noise` are unchanged. OMP Desktop limits the allocation ceiling in
`protected-records.ts`. The protected-only envelope, profile negotiation and endpoint lifecycle
in `src/channel.ts` implement the OMP Desktop mobile protocol. Noble dependencies are pinned
to the upstream versions in pnpm-lock.yaml.
