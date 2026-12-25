#!/usr/bin/env node
// Writes deterministic GPX/TCX fixtures for verification journeys.
// The repo .gitignore excludes *.gpx and *.tcx, so fixtures are generated, not committed.
//
//   node make-fixtures.mjs <out-dir>
//
// verify-run.tcx  TCX, activity name "Verify Morning Run", 3 laps x 60 trackpoints
//                 (5 s apart, ~1 km per lap), heart rate 140/150/160, cadence, altitude
//                 climbing / flat / descending. Laps show as "Lap 1".."Lap 3".
// verify-ride.gpx GPX 1.1, 2 <trk> laps named "Climb" and "Descent", 40 trkpt each, with
//                 time and elevation, and no file-level <metadata><name> (like Strava
//                 and Garmin exports), so the activity is named after the first track:
//                 "Climb". Renaming the activity writes <metadata><name>.

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const out = process.argv[2]
if (!out) {
  console.error('usage: make-fixtures.mjs <out-dir>')
  process.exit(2)
}
mkdirSync(out, { recursive: true })

const START = Date.parse('2026-06-01T07:00:00Z')
const LAT0 = 45.9
const LON0 = 6.12
const M_PER_DEG_LAT = 111_320
const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z')

function tcx() {
  const laps = []
  let t = START
  let dist = 0
  let lat = LAT0
  const step = 16.7 // metres per 5 s ≈ 3.34 m/s
  const profiles = [
    { hr: 140, alt: (i) => 450 + i * 0.5 },
    { hr: 150, alt: () => 480 },
    { hr: 160, alt: (i) => 480 - i * 0.5 },
  ]
  profiles.forEach((p, lapIndex) => {
    const lapStart = t
    const lapDist0 = dist
    const pts = []
    for (let i = 0; i < 60; i++) {
      pts.push(`            <Trackpoint>
              <Time>${iso(t)}</Time>
              <Position><LatitudeDegrees>${lat.toFixed(7)}</LatitudeDegrees><LongitudeDegrees>${LON0.toFixed(7)}</LongitudeDegrees></Position>
              <AltitudeMeters>${p.alt(i).toFixed(1)}</AltitudeMeters>
              <DistanceMeters>${dist.toFixed(1)}</DistanceMeters>
              <HeartRateBpm><Value>${p.hr + (i % 5)}</Value></HeartRateBpm>
              <Cadence>${84 + lapIndex}</Cadence>
            </Trackpoint>`)
      t += 5000
      dist += step
      lat += step / M_PER_DEG_LAT
    }
    laps.push(`      <Lap StartTime="${iso(lapStart)}">
        <TotalTimeSeconds>${(t - lapStart) / 1000}</TotalTimeSeconds>
        <DistanceMeters>${(dist - lapDist0).toFixed(1)}</DistanceMeters>
        <Calories>${70 + lapIndex * 5}</Calories>
        <AverageHeartRateBpm><Value>${p.hr + 2}</Value></AverageHeartRateBpm>
        <MaximumHeartRateBpm><Value>${p.hr + 4}</Value></MaximumHeartRateBpm>
        <Intensity>Active</Intensity>
        <TriggerMethod>Distance</TriggerMethod>
        <Track>
${pts.join('\n')}
        </Track>
      </Lap>`)
  })
  return `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">
  <Activities>
    <Activity Sport="Running">
      <Id>${iso(START)}</Id>
${laps.join('\n')}
      <Notes>Verify Morning Run</Notes>
      <Creator xsi:type="Device_t" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><Name>lapcraft-verify</Name></Creator>
    </Activity>
  </Activities>
</TrainingCenterDatabase>
`
}

function gpx() {
  let t = START
  let lat = LAT0
  const trk = (name, ele) => {
    const pts = []
    for (let i = 0; i < 40; i++) {
      pts.push(`      <trkpt lat="${lat.toFixed(7)}" lon="${LON0.toFixed(7)}"><ele>${ele(i).toFixed(1)}</ele><time>${iso(t)}</time></trkpt>`)
      t += 10_000
      lat += 60 / M_PER_DEG_LAT
    }
    return `  <trk>
    <name>${name}</name>
    <trkseg>
${pts.join('\n')}
    </trkseg>
  </trk>`
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="lapcraft-verify" xmlns="http://www.topografix.com/GPX/1/1">
${trk('Climb', (i) => 500 + i * 4)}
${trk('Descent', (i) => 656 - i * 4)}
</gpx>
`
}

writeFileSync(join(out, 'verify-run.tcx'), tcx())
writeFileSync(join(out, 'verify-ride.gpx'), gpx())
console.log(join(out, 'verify-run.tcx'))
console.log(join(out, 'verify-ride.gpx'))
