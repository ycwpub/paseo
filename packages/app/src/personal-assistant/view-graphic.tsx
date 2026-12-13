/* oxlint-disable react-perf/jsx-no-new-object-as-prop -- Schema-validated vectors use data-dependent coordinates. */
/* oxlint-disable react/no-array-index-key, complexity -- Immutable protocol vector lists have no stable IDs; rendering branches follow the closed component union. */
import type { ReactNode } from "react";
import Svg, {
  Circle,
  G,
  Line,
  Path,
  Polygon,
  Polyline,
  Rect,
  Text as Label,
} from "react-native-svg";
import type {
  PersonaViewComponent,
  PersonaViewDiagramNode,
} from "@getpaseo/protocol/extension-compatibility";
import { Card, Text } from "./ui";
type Graphic = Extract<
  PersonaViewComponent,
  { type: "chart" | "diagram" | "map" | "graph" | "scene" }
>;
const colors = ["#375bd2", "#16856b", "#c8622e", "#8251a8"];
const num = (v: unknown, fallback = 0) =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;
function diagram(n: PersonaViewDiagramNode, i: number): ReactNode {
  const fill = typeof n.fill_color === "string" ? n.fill_color : "#375bd2";
  const stroke = typeof n.stroke_color === "string" ? n.stroke_color : "#333";
  const props = { fill, stroke, strokeWidth: num(n.stroke_width, 1), opacity: num(n.opacity, 1) };
  switch (n.kind) {
    case "rect":
      return (
        <Rect
          key={i}
          {...props}
          x={num(n.x)}
          y={num(n.y)}
          width={num(n.w)}
          height={num(n.h)}
          rx={num(n.rx)}
        />
      );
    case "circle":
      return <Circle key={i} {...props} cx={num(n.x)} cy={num(n.y)} r={num(n.r)} />;
    case "line":
      return <Line key={i} {...props} x1={num(n.x)} y1={num(n.y)} x2={num(n.x2)} y2={num(n.y2)} />;
    case "path":
      return <Path key={i} {...props} d={n.d ?? ""} />;
    case "text":
      return (
        <Label key={i} {...props} x={num(n.x)} y={num(n.y)} textAnchor={n.text_anchor}>
          {String(n.text ?? "")}
        </Label>
      );
    case "group":
      return <G key={i}>{n.children?.map(diagram)}</G>;
  }
}
export function ViewGraphic({ item }: { item: Graphic }) {
  let drawing: ReactNode,
    box = "0 0 600 240",
    title = "",
    details: string[] = [];
  switch (item.type) {
    case "diagram":
      box = item.view_box.join(" ");
      title = item.alt;
      drawing = item.nodes.map(diagram);
      break;
    case "chart": {
      title = item.title ?? item.kind;
      const points = item.series.flatMap((s) => s.points);
      const lo = Math.min(0, ...points.map((p) => p.low ?? p.value));
      const hi = Math.max(1, ...points.map((p) => p.high ?? p.value));
      const y = (v: number) => 200 - ((v - lo) / (hi - lo)) * 170;
      details = item.series.flatMap((s) =>
        s.points.map(
          (p) =>
            (s.name ?? "") +
            " " +
            p.label +
            ": " +
            (p.display ?? p.value) +
            " " +
            (item.unit ?? ""),
        ),
      );
      if (item.kind === "pie" || item.kind === "donut") {
        const sum = points.reduce((total, p) => total + Math.max(0, p.value), 0);
        let start = -Math.PI / 2;
        drawing = points.map((p, i) => {
          const angle = sum ? (Math.max(0, p.value) / sum) * Math.PI * 2 : 0;
          const end = start + angle;
          const a = { x: 300 + 80 * Math.cos(start), y: 120 + 80 * Math.sin(start) },
            b = { x: 300 + 80 * Math.cos(end), y: 120 + 80 * Math.sin(end) };
          start = end;
          return angle >= Math.PI * 2 - 0.0001 ? (
            <Circle key={i} cx={300} cy={120} r={80} fill={colors[i % 4]} />
          ) : (
            <Path
              key={i}
              d={
                "M300,120 L" +
                a.x +
                "," +
                a.y +
                " A80,80 0 " +
                (angle > Math.PI ? 1 : 0) +
                ",1 " +
                b.x +
                "," +
                b.y +
                " Z"
              }
              fill={colors[i % 4]}
            />
          );
        });
        if (item.kind === "donut")
          drawing = (
            <>
              {drawing}
              <Circle cx={300} cy={120} r={45} fill="white" />
              <Label x={300} y={125} textAnchor="middle">
                {item.center ?? sum}
              </Label>
            </>
          );
        break;
      }
      drawing = item.series.map((s, j) => {
        const color = colors[j % colors.length],
          width = 540 / Math.max(1, s.points.length);
        if (item.kind === "line" || item.kind === "area")
          return (
            <Polyline
              key={j}
              fill="none"
              stroke={color}
              strokeWidth={2}
              points={s.points.map((p, i) => 30 + i * width + "," + y(p.value)).join(" ")}
            />
          );
        return (
          <G key={j}>
            {s.points.map((p, i) => (
              <G key={i}>
                {p.open !== undefined && p.close !== undefined ? (
                  <>
                    <Line
                      x1={30 + i * width}
                      x2={30 + i * width}
                      y1={y(p.high ?? p.value)}
                      y2={y(p.low ?? p.value)}
                      stroke={color}
                    />
                    <Rect
                      x={25 + i * width}
                      y={y(Math.max(p.open, p.close))}
                      width={10}
                      height={Math.max(1, Math.abs(y(p.open) - y(p.close)))}
                      fill={color}
                    />
                  </>
                ) : (
                  <Rect
                    x={30 + i * width + j * 8}
                    y={Math.min(y(0), y(p.value))}
                    width={Math.max(1, width / (item.series.length + 1) - 4)}
                    height={Math.abs(y(p.value) - y(0))}
                    fill={color}
                  />
                )}
                <Label x={30 + i * width} y={220} fontSize={10}>
                  {p.label}
                </Label>
              </G>
            ))}
          </G>
        );
      });
      break;
    }
    case "graph": {
      title = "关系图";
      const positions = new Map(
        item.nodes.map((n, i) => [n.id, { x: 30 + (i % 4) * 145, y: 30 + Math.floor(i / 4) * 60 }]),
      );
      box = "0 0 600 " + Math.max(240, Math.ceil(item.nodes.length / 4) * 60 + 20);
      drawing = (
        <>
          {item.edges?.map((e, i) => {
            const a = positions.get(e.from),
              b = positions.get(e.to);
            return a && b ? (
              <Line key={i} x1={a.x + 50} y1={a.y + 12} x2={b.x + 50} y2={b.y + 12} stroke="#888" />
            ) : null;
          })}
          {item.nodes.map((n, i) => {
            const p = positions.get(n.id)!;
            return (
              <G key={i}>
                <Rect x={p.x} y={p.y} width={120} height={32} rx={5} fill="#e6ebff" />
                <Label x={p.x + 5} y={p.y + 20} fontSize={11}>
                  {n.title}
                </Label>
              </G>
            );
          })}
        </>
      );
      details = [
        ...item.nodes.map((n) => n.title + " " + (n.subtitle ?? "")),
        ...(item.edges?.map((e) => e.from + " → " + e.to + " " + (e.label ?? "")) ?? []),
      ];
      break;
    }
    case "map": {
      title = item.title ?? item.alt;
      const coords = [...(item.markers ?? []), ...(item.routes?.flatMap((r) => r.points) ?? [])];
      const minLat = Math.min(0, ...coords.map((c) => c.lat)),
        maxLat = Math.max(1, ...coords.map((c) => c.lat));
      const minLon = Math.min(0, ...coords.map((c) => c.lon)),
        maxLon = Math.max(1, ...coords.map((c) => c.lon));
      const pos = (c: { lat: number; lon: number }) => ({
        x: 20 + ((c.lon - minLon) / (maxLon - minLon)) * 550,
        y: 210 - ((c.lat - minLat) / (maxLat - minLat)) * 180,
      });
      drawing = (
        <>
          {item.routes?.map((r, i) => (
            <Polyline
              key={i}
              fill="none"
              stroke={colors[i % 4]}
              strokeWidth={3}
              points={r.points
                .map((c) => {
                  const p = pos(c);
                  return p.x + "," + p.y;
                })
                .join(" ")}
            />
          ))}
          {item.markers?.map((m, i) => {
            const p = pos(m);
            return (
              <G key={i}>
                <Circle cx={p.x} cy={p.y} r={5} fill="#375bd2" />
                <Label x={p.x + 7} y={p.y} fontSize={11}>
                  {m.label}
                </Label>
              </G>
            );
          })}
        </>
      );
      details =
        item.routes?.map(
          (r) => (r.label ?? r.id) + " " + (r.summary ?? "") + " " + (r.distance_meters ?? 0) + "m",
        ) ?? [];
      break;
    }
    case "scene": {
      title = item.alt;
      details = [
        "场景俯视投影 · " + (item.caption ?? ""),
        ...(item.labels?.map((l) => l.text) ?? []),
      ];
      drawing = item.shapes.map((s, i) => {
        if (s.kind === "prism")
          return (
            <Polygon
              key={i}
              points={s.points
                .map((p) => 300 + (p[0] ?? 0) * 20 + "," + (120 + (p[1] ?? 0) * 20))
                .join(" ")}
              fill={colors[i % 4]}
              opacity={0.5}
            />
          );
        const x = 300 + (s.center[0] ?? 0) * 20,
          y = 120 + (s.center[1] ?? 0) * 20;
        return s.kind === "cylinder" ? (
          <Circle key={i} cx={x} cy={y} r={s.radius * 20} fill={colors[i % 4]} opacity={0.5} />
        ) : (
          <Rect
            key={i}
            x={x - (s.size[0] ?? 1) * 10}
            y={y - (s.size[1] ?? 1) * 10}
            width={(s.size[0] ?? 1) * 20}
            height={(s.size[1] ?? 1) * 20}
            fill={colors[i % 4]}
            opacity={0.5}
          />
        );
      });
      break;
    }
  }
  return (
    <Card>
      <Text accessibilityRole="header">{title}</Text>
      <Svg width="100%" height={240} viewBox={box} accessibilityLabel={title}>
        {drawing}
      </Svg>
      {details.map((d, i) => (
        <Text key={i}>{d}</Text>
      ))}
    </Card>
  );
}
