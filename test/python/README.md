# Python oracle and data helpers

`oracle.py` flies the Calisto rocket on a Cesaroni M1670 and a 24 mm hobby rocket on an Estes C6 in RocketPy and compares apogee,
maximum speed and time to apogee with the JavaScript simulator (limit 2 percent). `oracle.py` calls `node test/physics/export_inputs.mjs` itself to export the JavaScript inputs and Cd tables as JSON.

Run (RocketPy needs Python 3.12 and netcdf4 1.7.2 to build on macOS):

    uv run --python 3.12 --with rocketpy --with "netcdf4==1.7.2" python -I test/python/oracle.py

Plain `uv run --with rocketpy ...` picks the newest Python and fails building netcdf4, so the two pins are required.

`real_env.py` extracts the ground conditions of the two real flights from RocketPy's ERA5 files into `test/physics/real_env.json`
(same uv command, with the RocketPy repository path in `RP_DATA`). `fetch_motors.mjs` builds `data/motors/` from thrustcurve.org.
