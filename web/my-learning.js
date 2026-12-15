const GRADE_POINTS = new Map([["S", 10], ["A+", 9], ["A", 8], ["B+", 7], ["B", 6]]);
const MAX_SESSIONS = 1_000_000;
const countLabel = (count) => count === 1 ? "session" : "sessions";

export function calculateAttendance(attended, total) {
  if (!Number.isInteger(attended) || !Number.isInteger(total) ||
      total < 1 || total > MAX_SESSIONS || attended < 0 || attended > total) return null;
  const margin = 5 * attended - 4 * total;
  return {
    percent: 100 * attended / total,
    canMiss: Math.max(0, Math.floor(margin / 4)),
    mustAttend: Math.max(0, -margin),
  };
}

export function calculateCgpa(gradeCounts) {
  let totalCourses = 0;
  let weightedPoints = 0;
  for (const [grade, points] of GRADE_POINTS) {
    const count = gradeCounts[grade] ?? 0;
    if (!Number.isSafeInteger(count) || count < 0) return null;
    totalCourses += count;
    weightedPoints += count * points;
  }
  return totalCourses && Number.isSafeInteger(weightedPoints)
    ? { value: weightedPoints / totalCourses, totalCourses } : null;
}

export function renderMyLearning(view, back, openExams) {
  const gradeFields = Array.from(GRADE_POINTS, ([grade, points]) => `
    <label>No. of ${grade} grades (${points} points)
      <input class="input" name="${grade}" type="number" inputmode="numeric"
        min="0" step="1" placeholder="0">
    </label>`).join("");
  view.innerHTML = `
    <button type="button" class="link" data-learning-back>← Back to More</button>
    <h1 tabindex="-1">MyLearning</h1>
    <div class="learning-grid">
      <section class="card" aria-labelledby="learning-attendance-title">
        <h2 id="learning-attendance-title">Attendance</h2>
        <p class="muted">Minimum attendance is 80%. Count each class or session separately.</p>
        <form data-attendance>
          <div class="learning-fields">
            <label>Sessions attended
              <input class="input" name="attended" type="number" inputmode="numeric" min="0" max="${MAX_SESSIONS}" required>
            </label>
            <label>No. of total classes
              <input class="input" name="total" type="number" inputmode="numeric" min="1" max="${MAX_SESSIONS}" required>
            </label>
          </div>
          <div class="row"><button type="submit" class="btn">Calculate attendance</button></div>
          <output class="learning-result" aria-live="polite"></output>
        </form>
      </section>
      <section class="card" aria-labelledby="learning-cgpa-title">
        <h2 id="learning-cgpa-title">CGPA calculator</h2>
        <p class="muted">Enter how many courses received each grade. This estimate counts each course equally.</p>
        <form data-cgpa>
          <div class="learning-fields">${gradeFields}</div>
          <div class="row">
            <button type="submit" class="btn">Calculate CGPA</button>
          </div>
          <output class="learning-result" aria-live="polite"></output>
        </form>
      </section>
    </div>
    <p><button type="button" class="link" data-learning-exams>View exams →</button></p>`;

  const backButton = view.querySelector("[data-learning-back]");
  backButton.onclick = back;
  view.querySelector("[data-learning-exams]").onclick = openExams;
  view.querySelector("h1").focus();

  const attendanceForm = view.querySelector("[data-attendance]");
  const attendanceResult = attendanceForm.querySelector("output");
  attendanceForm.oninput = () => { attendanceResult.textContent = ""; };
  attendanceForm.onsubmit = (event) => {
    event.preventDefault();
    const { attended, total } = attendanceForm.elements;
    const result = calculateAttendance(attended.valueAsNumber, total.valueAsNumber);
    if (!result) {
      attendanceResult.textContent = "Sessions attended must be between zero and the total number of classes.";
      return;
    }
    const { percent, canMiss, mustAttend } = result;
    const rounded = percent.toFixed(2);
    const percentage = mustAttend && rounded === "80.00" ? "Just under 80%" : rounded + "%";
    const advice = mustAttend
      ? `You can miss 0 sessions. Attend the next ${mustAttend} ${countLabel(mustAttend)} in a row to reach 80%.`
      : `You can miss the next ${canMiss} ${countLabel(canMiss)} and stay at or above 80%.`;
    attendanceResult.innerHTML = `<strong>${percentage}</strong><br>${advice}`;
  };

  const cgpaForm = view.querySelector("[data-cgpa]");
  const cgpaResult = cgpaForm.querySelector("output");
  cgpaForm.oninput = () => { cgpaResult.textContent = ""; };
  cgpaForm.onsubmit = (event) => {
    event.preventDefault();
    const counts = Object.fromEntries(Array.from(GRADE_POINTS.keys(), (grade) => {
      const field = cgpaForm.elements.namedItem(grade);
      return [grade, field.value === "" ? 0 : field.valueAsNumber];
    }));
    const result = calculateCgpa(counts);
    if (!result) {
      cgpaResult.textContent = "Enter the number of courses for at least one grade.";
      return;
    }
    cgpaResult.innerHTML = `<strong>${result.value.toFixed(2)} / 10</strong><br>
      Based on ${result.totalCourses} ${result.totalCourses === 1 ? "course" : "courses"}.`;
  };
}
