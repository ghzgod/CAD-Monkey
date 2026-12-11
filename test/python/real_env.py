"""Extracts ground conditions from RocketPy's bundled ERA5 reanalysis files for the two real flights, and prints the
RocketPy result next to the measured apogee. Output JSON goes to the path in argv[1].
Run: uv run --python 3.12 --with rocketpy --with netcdf4==1.7.2 python -I test/python/real_env.py out.json
(the ERA5 and flight data files are read from the installed RocketPy clone path given in RP_DATA)."""
import json
import os
import sys

from rocketpy import Environment

DATA = os.environ.get("RP_DATA", "/tmp/rpclone/src")


def env_for(lat, lon, date, elev, nc):
    env = Environment(gravity=9.81, latitude=lat, longitude=lon, date=date, elevation=elev)
    env.set_atmospheric_model(type="Reanalysis", file=os.path.join(DATA, nc), dictionary="ECMWF", pressure_conversion_factor="hPa")
    h = elev + 10
    wx, wy = env.wind_velocity_x(h), env.wind_velocity_y(h)
    import math
    speed = math.hypot(wx, wy)
    # wind blows toward (east=wx, north=wy); "from" bearing clockwise from north
    from_bearing = (math.degrees(math.atan2(-wx, -wy)) + 360) % 360
    prof = {int(a): [env.temperature(elev + a), env.pressure(elev + a), env.wind_velocity_x(elev + a), env.wind_velocity_y(elev + a)] for a in (0, 100, 500, 1000, 1500)}
    return {"elevation": elev, "temperature": env.temperature(elev), "pressure": env.pressure(elev), "windSpeed10": speed, "windFromDeg": from_bearing, "profile": prof}


out = {
    "bellaLui": env_for(47.213476, 9.003336, (2020, 2, 22, 13), 407, "data/weather/bella_lui_weather_data_ERA5.nc"),
    "ndrt": env_for(41.775447, -86.572467, (2020, 2, 23, 16), 206, "data/weather/ndrt_2020_weather_data_ERA5.nc"),
}
json.dump(out, open(sys.argv[1], "w"), indent=1)
print(json.dumps(out, indent=1))
