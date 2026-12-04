(() => {
  'use strict';

  const board = document.querySelector('.board');
  const stages = document.getElementById('stages');
  const nav = document.getElementById('otherProjectsNav');
  const section = document.getElementById('otherProjectsSection');
  const desktop = matchMedia('(min-width:850px)');
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const path = document.createElementNS(ns, 'path');
  svg.id = 'projectConnector';
  svg.setAttribute('aria-hidden', 'true');
  svg.append(path);
  board.append(svg);

  const point = (x, y) => ({x, y});
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const midpoint = (a, b) => point((a.x + b.x) / 2, (a.y + b.y) / 2);
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const coordinates = ({x, y}) => [x, y].join(' ');
  const padded = (r, gap) => ({
    left: r.left - gap, right: r.right + gap, top: r.top - gap, bottom: r.bottom + gap
  });

  function intersects(a, b, rect) {
    let enter = 0, exit = 1;
    for (const [axis, min, max] of [['x', rect.left, rect.right], ['y', rect.top, rect.bottom]]) {
      const delta = b[axis] - a[axis];
      if (!delta) {
        if (a[axis] <= min || a[axis] >= max) return false;
        continue;
      }
      const first = (min - a[axis]) / delta, last = (max - a[axis]) / delta;
      enter = Math.max(enter, Math.min(first, last));
      exit = Math.min(exit, Math.max(first, last));
      if (enter >= exit) return false;
    }
    return true;
  }

  function curveIsClear(a, b, c, d, obstacles) {
    // Subdivide only near an obstacle. Each curve fragment stays within its control points.
    const left = Math.min(a.x, b.x, c.x, d.x), right = Math.max(a.x, b.x, c.x, d.x);
    const top = Math.min(a.y, b.y, c.y, d.y), bottom = Math.max(a.y, b.y, c.y, d.y);
    const nearby = obstacles.filter(r => left < r.right && right > r.left && top < r.bottom && bottom > r.top);
    if (!nearby.length) return true;
    if (right - left <= 0.5 && bottom - top <= 0.5) return false;
    const ab = midpoint(a, b), bc = midpoint(b, c), cd = midpoint(c, d);
    const abc = midpoint(ab, bc), bcd = midpoint(bc, cd), middle = midpoint(abc, bcd);
    return curveIsClear(a, ab, abc, middle, nearby) && curveIsClear(middle, bcd, cd, d, nearby);
  }

  function sideRoute(anchors, edge, bounds, obstacles) {
    // Keep space for a horizontal exit from the button and a vertical entry into the board.
    const turnY = edge.y + 10;
    for (const {start, direction} of anchors) {
      const lane = clamp(start.x + direction * 14, bounds.left, bounds.right);
      if (Math.abs(start.x - lane) < 8 || start.y <= turnY) continue;
      const edgeX = clamp(start.x - direction * 12, edge.left, edge.right);
      if (Math.abs(edgeX - lane) < 8) continue;
      const route = [start, point(lane, start.y), point(lane, turnY), point(edgeX, turnY), point(edgeX, edge.y)];
      if (route.slice(1).every((end, i) => !obstacles.some(rect => intersects(route[i], end, rect)))) return route;
    }
  }

  function detourPastNext(start, edge, above, obstacles) {
    if (start.y <= above.bottom || !intersects(start, point(start.x, edge.y), padded(above, 2))) return;
    const turnY = (start.y + above.bottom) / 2;
    const lanes = [above.left - 14, above.right + 14].sort((a, b) => Math.abs(start.x - a) - Math.abs(start.x - b));
    for (const lane of lanes) {
      if (lane < edge.left || lane > edge.right) continue;
      const route = [start, point(start.x, turnY), point(lane, turnY), point(lane, edge.y)];
      if (route.slice(1).every((end, i) => !obstacles.some(rect => intersects(route[i], end, rect)))) return route;
    }
  }

  function bottomRowRoute(selected, target, edge, bounds, obstacles) {
    const rowList = selected.closest('.other-projects-list');
    if (!rowList) return;
    const buttons = [...rowList.querySelectorAll('[data-project-nav]')].filter(button => button.getClientRects().length);
    const tops = buttons.map(button => button.getBoundingClientRect().top);
    const rowTop = selected.getBoundingClientRect().top;
    // Use the visible rows after wrapping, regardless of how many projects the list contains.
    if (rowTop - Math.min(...tops) < 1 || Math.max(...tops) - rowTop >= 1) return;

    const start = point((target.left + target.right) / 2, target.bottom);
    const below = Math.max(target.bottom, ...obstacles.map(rect => rect.bottom)) + 14;
    const left = Math.min(target.left, ...obstacles.map(rect => rect.left));
    const right = Math.max(target.right, ...obstacles.map(rect => rect.right));
    const lanes = [
      Math.max(bounds.left, left - 14),
      Math.min(bounds.right, right + 14)
    ].filter(lane => lane < left || lane > right);
    const horizontalTravel = lane => Math.abs(lane - start.x) + Math.abs(lane - clamp(lane, edge.left, edge.right));
    for (const lane of lanes.sort((a, b) => horizontalTravel(a) - horizontalTravel(b))) {
      const edgeX = clamp(lane, edge.left, edge.right);
      const route = [start, point(start.x, below), point(lane, below)];
      if (edgeX !== lane) route.push(point(lane, edge.y + 10), point(edgeX, edge.y + 10));
      route.push(point(edgeX, edge.y));
      if (route.slice(1).every((end, i) => !obstacles.some(rect => intersects(route[i], end, rect)))) return route;
    }
  }

  function findRoute(start, edge, bounds, obstacles) {
    // Use the exact obstacle edges so narrow gaps remain available at any viewport width.
    const axis = (values, min, max) => [...new Set(values.filter(value => value >= min && value <= max))].sort((a, b) => a - b);
    const xs = axis([bounds.left, bounds.right, edge.left, edge.right, start.x,
      ...obstacles.flatMap(r => [r.left, r.right])], bounds.left, bounds.right);
    const ys = axis([edge.y, start.y, ...obstacles.flatMap(r => [r.top, r.bottom])], edge.y, start.y);
    const columns = xs.length;
    const origin = ys.indexOf(start.y) * columns + xs.indexOf(start.x);
    const previous = new Map([[origin, -1]]);
    const queue = [origin];
    const at = id => point(xs[id % columns], ys[Math.floor(id / columns)]);

    for (let index = 0; index < queue.length; index++) {
      const id = queue[index], x = id % columns, y = Math.floor(id / columns), current = at(id);
      if (y === 0 && current.x >= edge.left && current.x <= edge.right) {
        const route = [];
        for (let step = id; step !== -1; step = previous.get(step)) route.push(at(step));
        return route.reverse().filter((p, i, all) => {
          const a = all[i - 1], b = all[i + 1];
          return !a || !b || (a.x !== b.x && a.y !== b.y);
        });
      }
      for (const [dx, dy] of [[0, -1], [-1, 0], [1, 0], [0, 1]]) {
        const nx = x + dx, ny = y + dy, next = ny * columns + nx;
        if (nx < 0 || nx >= columns || ny < 0 || ny >= ys.length || previous.has(next)) continue;
        if (ny === 0 && (xs[nx] < edge.left || xs[nx] > edge.right)) continue;
        if (obstacles.some(rect => intersects(current, at(next), rect))) continue;
        previous.set(next, id);
        queue.push(next);
      }
    }
  }

  function roundedPath(points, obstacles, maxRadius = 8) {
    let d = 'M ' + coordinates(points[0]);
    for (let i = 1; i < points.length - 1; i++) {
      const a = points[i - 1], corner = points[i], b = points[i + 1];
      const incoming = distance(a, corner), outgoing = distance(corner, b);
      let radius = Math.min(maxRadius, incoming / 2, outgoing / 2);
      while (radius >= 0.5) {
        const entry = point(corner.x + (a.x - corner.x) * radius / incoming, corner.y + (a.y - corner.y) * radius / incoming);
        const exit = point(corner.x + (b.x - corner.x) * radius / outgoing, corner.y + (b.y - corner.y) * radius / outgoing);
        if (curveIsClear(entry, midpoint(entry, corner), midpoint(exit, corner), exit, obstacles)) {
          d += ' L ' + coordinates(entry) + ' C ' + [midpoint(entry, corner), midpoint(exit, corner), exit].map(coordinates).join(' ');
          break;
        }
        radius /= 2;
      }
      if (radius < 0.5) d += ' L ' + coordinates(corner);
    }
    return d + ' L ' + coordinates(points.at(-1));
  }

  function draw() {
    path.removeAttribute('d');
    if (!desktop.matches || section.hidden) return;
    const selected = nav.querySelector('[data-project-nav][aria-pressed="true"]');
    if (!selected || !stages.getClientRects().length) return;

    const origin = svg.getBoundingClientRect();
    const local = r => ({
      left: r.left - origin.left, right: r.right - origin.left,
      top: r.top - origin.top, bottom: r.bottom - origin.top
    });
    const target = local(selected.getBoundingClientRect());
    const stage = local(stages.getBoundingClientRect());
    if (target.top <= stage.bottom + 2) return;
    const bounds = {left: 1, right: origin.width - 1};
    const edge = {left: stage.left + 12, right: stage.right - 12, y: stage.bottom};
    const obstacles = [...nav.querySelectorAll('button, .other-priority-label, .project-nav-count')]
      .filter(el => el !== selected && el.getClientRects().length)
      .map(el => {
        let rect = el.getBoundingClientRect();
        if (el.matches('.other-priority-label')) {
          const range = document.createRange();
          range.selectNodeContents(el);
          rect = range.getBoundingClientRect();
        }
        return padded(local(rect), 2);
      });

    const bottomRoute = bottomRowRoute(selected, target, edge, bounds, obstacles);
    if (bottomRoute) {
      path.setAttribute('d', roundedPath(bottomRoute, obstacles));
      return;
    }

    const top = point((target.left + target.right) / 2, target.top);
    const end = point(top.x, edge.y);
    if (end.x >= edge.left && end.x <= edge.right && !obstacles.some(rect => intersects(top, end, rect))) {
      path.setAttribute('d', 'M ' + coordinates(top) + ' L ' + coordinates(end));
      return;
    }

    const sideY = (target.top + target.bottom) / 2;
    const sides = [
      {start: point(target.left, sideY), direction: -1},
      {start: point(target.right, sideY), direction: 1}
    ];
    const sideObstacles = [...obstacles, target];
    const side = sideRoute(sides, edge, bounds, sideObstacles);
    if (side) {
      path.setAttribute('d', roundedPath(side, sideObstacles));
      return;
    }

    const nextProject = nav.querySelector('.other-priority-project button');
    if (nextProject && nextProject !== selected) {
      const detour = detourPastNext(top, edge, local(nextProject.getBoundingClientRect()), obstacles);
      if (detour) {
        path.setAttribute('d', roundedPath(detour, obstacles, 10));
        return;
      }
    }

    const protectedAreas = [...obstacles, padded(target, 2)];
    const widerClearance = [...obstacles.map(rect => padded(rect, 1.5)), padded(target, 2)];
    const anchors = [
      {start: top, entry: point(top.x, top.y - 2)},
      ...sides.map(({start, direction}) => ({start, entry: point(start.x + direction * 2, start.y)}))
    ];
    for (const {start, entry} of anchors) {
      if (entry.x < bounds.left || entry.x > bounds.right || obstacles.some(rect => intersects(start, entry, rect))) continue;
      const route = findRoute(entry, edge, bounds, widerClearance) || findRoute(entry, edge, bounds, protectedAreas);
      if (!route) continue;
      path.setAttribute('d', roundedPath([start, ...route], protectedAreas));
      return;
    }
  }

  let frame = 0;
  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(draw);
  };
  new MutationObserver(schedule).observe(nav, {childList: true, subtree: true, attributes: true, attributeFilter: ['aria-pressed']});
  const resize = new ResizeObserver(schedule);
  [board, stages, nav].forEach(element => resize.observe(element));
  window.addEventListener('resize', schedule);
  desktop.addEventListener('change', schedule);
  schedule();
})();
