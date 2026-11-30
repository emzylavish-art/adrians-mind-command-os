import { test } from "node:test";
import assert from "node:assert/strict";
import type { TradingRow } from "./trading-overview.ts";
import { equityObservations, equityRange, ledgerWindow, positionExposure, receiptState, workerReading } from "./trading-analytics.ts";

test("observations sort by actual calendar day, exclude invalid and duplicate rows and preserve zero", () => {
  const rows: TradingRow[] = [{date:"2026-11-30",equity:8,realized:0},{date:"2026-11-25",equity:10},{date:"2026-11-29",equity:0},{date:"2026-02-30",equity:50},{date:"2026-11-28",equity:100},{date:"2026-11-28",equity:99}];
  const points = equityObservations(rows)!;
  assert.deepEqual(points.map(p=>p.equity),[10,0,8]);
  assert.equal(points[1].drawdown,1);
  assert.equal(points[2].realized,0);
  assert.equal(points[1].realized,null);
  assert.equal(equityRange(points)?.change,-2);
  assert.deepEqual(ledgerWindow(points,2).map(p=>p.date),["2026-11-29","2026-11-30"]);
  assert.equal(equityObservations(null),null);
  assert.deepEqual(equityObservations([]),[]);
});
test("unknown drawdown or zero baseline is never divided", () => {
  const points=equityObservations([{date:"2026-11-01",equity:0},{date:"2026-11-02",equity:-2}])!;
  assert.equal(points[1].drawdown,null);
  assert.equal(equityRange(points)?.changeFraction,null);
});
test("exposure uses recorded base size and mark; incomplete snapshots do not invent totals", () => {
  const rows: TradingRow[]=[{symbol:"BTC-USDT",status:"open",size:0.01,mark:100},{symbol:"SOL-MEME",status:"open",size:2,mark:3},{symbol:"BTC-USDT",status:"closed",size:99,mark:500}];
  assert.equal(positionExposure(rows,2)?.gross,7);
  assert.equal(positionExposure(rows,3)?.gross,null);
  assert.equal(positionExposure([...rows,{symbol:"X",status:"open",size:1,mark:null}],3)?.gross,null);
  assert.equal(positionExposure([],0)?.gross,0);
  assert.equal(positionExposure(null,0),null);
});
test("control and worker labels do not claim execution or live status", () => {
  assert.equal(receiptState({action:"restart",state:"done",status:200}),"Restart request recorded");
  assert.equal(receiptState({state:"pulled"}),"Picked up; effect unconfirmed");
  assert.equal(receiptState({state:"done",status:503}),"Refused by backend");
  assert.equal(receiptState({state:"done",status:null}),"Outcome unknown");
  assert.equal(workerReading({loaded:true,heartbeatAge:0},false),"Historical heartbeat");
  assert.equal(workerReading({loaded:true,heartbeatAge:130},true),"Stale at snapshot");
  assert.equal(workerReading({loaded:false,heartbeatAge:0},true),"No heartbeat recorded");
});
