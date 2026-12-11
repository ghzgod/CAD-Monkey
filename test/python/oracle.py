"""RocketPy oracle for the CAD Monkey physics module.

Run:  uv run --with rocketpy python -I test/python/oracle.py

Our module exports the exact inputs (geometry, motor curve and masses, our zero-incidence Cd(Mach) tables) with
`node test/physics/export_inputs.mjs`; RocketPy then flies the same rocket on the same numbers and the apogee, maximum
speed and time to apogee are compared. Because both codes use the same Cd(Mach) table, the comparison isolates the
equations of motion, atmosphere, mass model, Barrowman stability and the rail phase, not the drag build-up (which
the real-flight tests cover).
"""
import json
import math
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
TOL = 0.02

from rocketpy import Environment, Flight, Function, Rocket, SolidMotor  # noqa: E402


def export_inputs():
    path = os.path.join(tempfile.mkdtemp(prefix="oracle_"), "inputs.json")
    subprocess.run(["node", os.path.join(ROOT, "test", "physics", "export_inputs.mjs"), path], check=True, cwd=ROOT)
    with open(path) as f:
        return json.load(f)


def rocketpy_flight(c):
    p = c["params"]
    mo = c["motor"]
    env = Environment(gravity=9.80665, latitude=45, longitude=0, elevation=0)
    env.set_atmospheric_model(type="standard_atmosphere")
    env.max_expected_height = 8000

    r_m = mo["diameter"] / 2
    h = mo["length"]
    case_mass = mo["totalMass"] - mo["propMass"]
    grain_h = 0.9 * h
    r_in = 0.1 * r_m
    vol = math.pi * (r_m ** 2 - r_in ** 2) * grain_h
    density = mo["propMass"] / vol
    burn = mo["t"][-1]
    thrust = [[t, f] for t, f in zip(mo["t"], mo["F"])]
    motor = SolidMotor(
        thrust_source=thrust,
        dry_mass=case_mass,
        dry_inertia=(case_mass * (3 * r_m ** 2 + h ** 2) / 12, case_mass * (3 * r_m ** 2 + h ** 2) / 12, case_mass * r_m ** 2 / 2),
        nozzle_radius=r_m,
        grain_number=1,
        grain_density=density,
        grain_outer_radius=r_m,
        grain_initial_inner_radius=r_in,
        grain_initial_height=grain_h,
        grain_separation=0,
        grains_center_of_mass_position=h / 2,
        center_of_dry_mass_position=h / 2,
        nozzle_position=0,
        burn_time=burn,
        throat_radius=0.3 * r_m,
        coordinate_system_orientation="nozzle_to_combustion_chamber",
    )
    cd_on = Function([tuple(x) for x in c["cdOn"]], "Mach Number", "Cd power on", "linear", "constant")
    cd_off_pts = c["cdOff"] if len(c["cdOff"]) > 3 else c["cdOn"]
    cd_off = Function([tuple(x) for x in cd_off_pts], "Mach Number", "Cd power off", "linear", "constant")
    rocket = Rocket(
        radius=p["radius"], mass=p["mass"], inertia=(p["Iyy"], p["Iyy"], p["Ixx"]),
        power_off_drag=cd_off, power_on_drag=cd_on, center_of_mass_without_motor=p.get("cgCoord", 0),
        coordinate_system_orientation="tail_to_nose",
    )
    rocket.add_motor(motor, position=p["motorNozzle"])
    kind = {"haack": "von karman", "ogive": "tangent", "cone": "conical"}[p["noseShape"]]
    rocket.add_nose(length=p["noseLen"], kind=kind, position=p["tip"])
    for f in p["fins"]:
        rocket.add_trapezoidal_fins(f["n"], root_chord=f["root"], tip_chord=f["tip"], span=f["span"], position=f["pos"],
                                    cant_angle=f.get("cant", 0), sweep_length=f.get("sweep", f["root"] - f["tip"]))
    if p.get("tail"):
        t = p["tail"]
        rocket.add_tail(top_radius=t["top"], bottom_radius=t["bottom"], length=t["len"], position=t["pos"])
    flight = Flight(rocket=rocket, environment=env, rail_length=c["rail"]["length"],
                    inclination=90 - math.degrees(c["rail"]["angle"]), heading=0, terminate_on_apogee=True)
    return flight, rocket


def main():
    cases = export_inputs()
    rows, ok = [], True
    for c in cases:
        flight, rocket = rocketpy_flight(c)
        theirs = {"apogee": flight.apogee - flight.env.elevation, "maxSpeed": flight.max_speed, "timeToApogee": flight.apogee_time,
                  "railExitSpeed": flight.out_of_rail_velocity}
        sm_theirs = rocket.static_margin(0)
        ours = c["ours"]
        print(f"\n== {c['name']}")
        for k in ("apogee", "maxSpeed", "timeToApogee", "railExitSpeed"):
            err = (ours[k] - theirs[k]) / theirs[k]
            good = abs(err) <= TOL
            if k != "railExitSpeed":
                ok &= good
            print(f"  {k:14s} ours {ours[k]:10.3f}  rocketpy {theirs[k]:10.3f}  err {100 * err:+6.2f} %  {'PASS' if good else 'FAIL'}"
                  + ("  (informational)" if k == "railExitSpeed" else ""))
        print(f"  static margin   ours(M0.3,loaded) {ours['staticMargin']:.3f} cal   rocketpy(t=0) {sm_theirs:.3f} cal")
        rows.append((c["name"], ours, theirs))
    print("\nORACLE", "PASS" if ok else "FAIL")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
