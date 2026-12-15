//! « Lever et coucher du soleil » widget: sunrise, sunset and solar noon computed on this PC from the
//! weather location (NOAA sunrise equation, ~1 min accuracy, standard −0.833° horizon). No network.

use chrono::{Duration, NaiveDate};
use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SunDay {
    /// Unix ms; None during polar night / midnight sun.
    pub sunrise: Option<i64>,
    pub sunset: Option<i64>,
    pub solar_noon: i64,
    /// "day" (sun never sets) | "night" (never rises) | "" (normal day).
    pub polar: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SunTimes {
    pub today: SunDay,
    pub tomorrow: SunDay,
}

/// Julian date -> Unix ms.
fn unix_ms(julian: f64) -> i64 {
    ((julian - 2_440_587.5) * 86_400_000.0).round() as i64
}

/// `date` is the local calendar date at the location; longitude east positive.
pub fn sun_day(latitude: f64, longitude: f64, date: NaiveDate) -> SunDay {
    let epoch = NaiveDate::from_ymd_opt(1970, 1, 1).expect("valid date");
    // Days since J2000.0 at noon of `date`.
    let n = (date - epoch).num_days() as f64 - 10_957.0;
    let j_star = n - longitude / 360.0;
    let m = (357.5291 + 0.985_600_28 * j_star).rem_euclid(360.0);
    let mr = m.to_radians();
    let c = 1.9148 * mr.sin() + 0.02 * (2.0 * mr).sin() + 0.0003 * (3.0 * mr).sin();
    let lambda = (m + c + 180.0 + 102.9372).rem_euclid(360.0).to_radians();
    let transit = 2_451_545.0 + j_star + 0.0053 * mr.sin() - 0.0069 * (2.0 * lambda).sin();
    let sin_decl = lambda.sin() * 23.4397_f64.to_radians().sin();
    let cos_decl = sin_decl.asin().cos();
    let phi = latitude.to_radians();
    let cos_hour = ((-0.833_f64).to_radians().sin() - phi.sin() * sin_decl) / (phi.cos() * cos_decl);
    let solar_noon = unix_ms(transit);
    if cos_hour > 1.0 {
        return SunDay { sunrise: None, sunset: None, solar_noon, polar: "night" };
    }
    if cos_hour < -1.0 {
        return SunDay { sunrise: None, sunset: None, solar_noon, polar: "day" };
    }
    let half_day = cos_hour.acos().to_degrees() / 360.0;
    SunDay { sunrise: Some(unix_ms(transit - half_day)), sunset: Some(unix_ms(transit + half_day)), solar_noon, polar: "" }
}

pub fn sun_times(latitude: f64, longitude: f64, today: NaiveDate) -> SunTimes {
    SunTimes { today: sun_day(latitude, longitude, today), tomorrow: sun_day(latitude, longitude, today + Duration::days(1)) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{DateTime, Utc};

    fn utc(ms: Option<i64>) -> String {
        DateTime::<Utc>::from_timestamp_millis(ms.expect("time")).expect("valid").format("%Y-%m-%d %H:%M").to_string()
    }

    fn near(ms: Option<i64>, expected: &str, minutes: i64) {
        let got = DateTime::<Utc>::from_timestamp_millis(ms.expect("time")).expect("valid");
        let want = DateTime::parse_from_str(&format!("{expected} +0000"), "%Y-%m-%d %H:%M %z").expect("parse").with_timezone(&Utc);
        assert!((got - want).num_minutes().abs() <= minutes, "got {}, expected ~{expected}", utc(ms));
    }

    #[test]
    fn strasbourg_summer_solstice() {
        // Published: sunrise 05:27, sunset 21:35 CEST (UTC+2).
        let d = sun_day(48.58, 7.75, NaiveDate::from_ymd_opt(2026, 6, 21).unwrap());
        near(d.sunrise, "2026-06-21 03:27", 3);
        near(d.sunset, "2026-06-21 19:35", 3);
    }

    #[test]
    fn new_york_winter_solstice() {
        // Published: sunrise 07:17, sunset 16:32 EST (UTC-5).
        let d = sun_day(40.7128, -74.006, NaiveDate::from_ymd_opt(2026, 12, 21).unwrap());
        near(d.sunrise, "2026-12-21 12:17", 3);
        near(d.sunset, "2026-12-21 21:32", 3);
    }

    #[test]
    fn polar_night_and_midnight_sun() {
        let tromso = (69.65, 18.96);
        assert_eq!(sun_day(tromso.0, tromso.1, NaiveDate::from_ymd_opt(2026, 12, 21).unwrap()).polar, "night");
        assert_eq!(sun_day(tromso.0, tromso.1, NaiveDate::from_ymd_opt(2026, 6, 21).unwrap()).polar, "day");
    }
}
