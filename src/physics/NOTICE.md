# Notices

## RocketPy (MIT)

The motor files in `data/motors/validation/` (`AeroTech_K828FJ.eng`, `Cesaroni_4895L1395-P.eng`, `Cesaroni_M1670.eng`) and the flight
parameters used in `test/physics/rockets.mjs` come from the RocketPy project, which is distributed under the MIT license:

    MIT License. Copyright (c) RocketPy Team. Permission is hereby granted, free of charge, to any person obtaining a copy of this
    software and associated documentation files, to deal in the software without restriction, including without limitation the
    rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the software, subject to the
    inclusion of this notice. The software is provided "as is", without warranty of any kind.

`test/python/oracle.py` runs RocketPy itself as a reference simulator for comparison.

## Other sources

- Thrust curves in `data/motors/*.eng` are downloaded from thrustcurve.org; each index entry carries its license field.
- Aerodynamic and structural equations are ported from published papers and the OpenRocket technical documentation
  (equations only; no OpenRocket source code is used). Barrowman 1967 (NTRS 20010047838), NACA TN 4197, USSA 1976, CIPM-2007.
