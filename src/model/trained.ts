// Written by `npm run model:train` (server/model-train.ts). Do not edit by hand: rerun the trainer.
// Every figure under outOfSample comes from walk-forward predictions on dates the model had not seen.
export const TRAINED = {
  "trainedAt": "2026-12-16",
  "horizon": 20,
  "lambda": 0.05,
  "sources": {
    "stocks": "EquityPandit (49 stocks, split-adjusted using Yahoo)",
    "yahooStocks": 1,
    "index": "Investing.com"
  },
  "period": {
    "from": "2022-12-22",
    "to": "2026-11-16",
    "dates": 967,
    "rows": 47927,
    "stocks": 50
  },
  "features": [
    "ret5",
    "ret21",
    "mom6_1",
    "vol21",
    "volRatio",
    "rsi14",
    "dist50",
    "dist200",
    "high52",
    "relStr21",
    "volumeSurge",
    "beta63",
    "atrPct"
  ],
  "intercept": 0.029,
  "weights": [
    0.0183,
    -0.0292,
    -0.0448,
    0.0298,
    -0.1895,
    -0.1746,
    0.091,
    -0.1516,
    0.0664,
    -0.0337,
    0.0303,
    -0.0102,
    0.5267
  ],
  "ref": {
    "date": "2026-12-15",
    "stats": {
      "ret5": {
        "mean": -0.1641,
        "sd": 2.9122
      },
      "ret21": {
        "mean": 2.3322,
        "sd": 6.3951
      },
      "mom6_1": {
        "mean": 2.814,
        "sd": 11.6955
      },
      "vol21": {
        "mean": 26.3106,
        "sd": 6.6138
      },
      "volRatio": {
        "mean": 1.0506,
        "sd": 0.2092
      },
      "rsi14": {
        "mean": 54.7487,
        "sd": 10.9652
      },
      "dist50": {
        "mean": 4.7616,
        "sd": 5.4515
      },
      "dist200": {
        "mean": 4.9322,
        "sd": 10.9905
      },
      "high52": {
        "mean": -13.6576,
        "sd": 10.2304
      },
      "relStr21": {
        "mean": -0.8468,
        "sd": 6.3951
      },
      "volumeSurge": {
        "mean": -0.1607,
        "sd": 0.2832
      },
      "beta63": {
        "mean": 0.883,
        "sd": 0.2819
      },
      "atrPct": {
        "mean": 2.2989,
        "sd": 0.4518
      }
    }
  },
  "outOfSample": {
    "from": "2023-12-29",
    "to": "2026-11-16",
    "dates": 715,
    "predictions": 35580,
    "ic": -0.0078,
    "icT": -0.07,
    "spread": 0.142,
    "spreadT": 0.79,
    "topHit": 0.513,
    "byYear": [
      {
        "year": "2023",
        "ic": 0.0215,
        "spread": 2.93,
        "dates": 1
      },
      {
        "year": "2024",
        "ic": 0.008,
        "spread": 0.427,
        "dates": 249
      },
      {
        "year": "2025",
        "ic": -0.0428,
        "spread": -0.543,
        "dates": 249
      },
      {
        "year": "2026",
        "ic": 0.0141,
        "spread": 0.59,
        "dates": 216
      }
    ]
  },
  "baselines": [
    {
      "feature": "ret5",
      "ic": -0.0028,
      "icT": 0.22
    },
    {
      "feature": "ret21",
      "ic": -0.0172,
      "icT": 0.01
    },
    {
      "feature": "mom6_1",
      "ic": -0.0017,
      "icT": 0.2
    },
    {
      "feature": "vol21",
      "ic": 0.0197,
      "icT": 0.68
    },
    {
      "feature": "volRatio",
      "ic": 0.0077,
      "icT": -0.09
    },
    {
      "feature": "rsi14",
      "ic": -0.0157,
      "icT": -0.34
    },
    {
      "feature": "dist50",
      "ic": -0.0231,
      "icT": -0.32
    },
    {
      "feature": "dist200",
      "ic": -0.0111,
      "icT": 0.1
    },
    {
      "feature": "high52",
      "ic": -0.0138,
      "icT": -0.28
    },
    {
      "feature": "relStr21",
      "ic": -0.0173,
      "icT": 0.01
    },
    {
      "feature": "volumeSurge",
      "ic": 0.0324,
      "icT": -0.14
    },
    {
      "feature": "beta63",
      "ic": 0.0184,
      "icT": 0.22
    },
    {
      "feature": "atrPct",
      "ic": 0.0323,
      "icT": 1.36
    }
  ],
  "otherHorizons": [
    {
      "horizon": 5,
      "dates": 730,
      "ic": 0.0014,
      "icT": 0.11,
      "spread": 0.018
    },
    {
      "horizon": 60,
      "dates": 675,
      "ic": 0.0144,
      "icT": 0.76,
      "spread": 1.031
    }
  ]
} as const;
