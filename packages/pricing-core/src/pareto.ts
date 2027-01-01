export interface ParetoPoint {
  id: string;
  cost: number | null;
  score: number | null;
}

/**
 * 비용 오름차순 정렬 후 누적 최대 점수를 갱신하는 점들을 추출해 파레토 프론티어를 계산한다.
 */
export function computeParetoFrontier<T extends ParetoPoint>(points: readonly T[]): T[] {
  const valid = points.filter(
    (p): p is T & { cost: number; score: number } =>
      p.cost !== null &&
      p.score !== null &&
      Number.isFinite(p.cost) &&
      Number.isFinite(p.score)
  );
  const sorted = [...valid].sort((a, b) => {
    if (a.cost !== b.cost) return a.cost - b.cost;
    return b.score - a.score;
  });

  const frontier: T[] = [];
  let maxScore = Number.NEGATIVE_INFINITY;
  for (const pt of sorted) {
    if (pt.score > maxScore) {
      frontier.push(pt);
      maxScore = pt.score;
    }
  }
  return frontier;
}

/**
 * 다른 후보에 비해 점수도 낮거나 같고 비용도 비싸거나 같은 열위(dominated) 모델을 제거한다.
 */
export function pruneDominatedModels<T extends ParetoPoint>(candidates: readonly T[]): T[] {
  const valid = candidates.filter(
    (c): c is T & { cost: number; score: number } =>
      c.cost !== null &&
      c.score !== null &&
      Number.isFinite(c.cost) &&
      Number.isFinite(c.score)
  );
  if (valid.length === 0) return [...candidates];

  const nullish = candidates.filter(
    (c) => c.cost === null || c.score === null || !Number.isFinite(c.cost as number) || !Number.isFinite(c.score as number)
  );

  const frontier = valid.filter((target) => {
    for (const other of valid) {
      if (other.id === target.id) continue;
      if (
        other.cost <= target.cost &&
        other.score >= target.score &&
        (other.cost < target.cost || other.score > target.score)
      ) {
        return false;
      }
    }
    return true;
  });
  return [...frontier, ...nullish] as T[];
}
