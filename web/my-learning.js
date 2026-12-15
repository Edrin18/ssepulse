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

export function calculateCgpa(courses) {
  let totalCredits = 0;
  let weightedPoints = 0;
  for (const { grade, credits } of courses) {
    const points = GRADE_POINTS.get(grade);
    if (points === undefined || !Number.isFinite(credits) || credits <= 0 || credits > 1000) return null;
    totalCredits += credits;
    weightedPoints += points * credits;
  }
  return totalCredits ? { value: weightedPoints / totalCredits, totalCredits } : null;
}

export function renderMyLearning(view, back, openExams) {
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
            <label>Sessions held
              <input class="input" name="total" type="number" inputmode="numeric" min="1" max="${MAX_SESSIONS}" required>
            </label>
          </div>
          <div class="row"><button type="submit" class="btn">Calculate attendance</button></div>
          <output class="learning-result" aria-live="polite"></output>
        </form>
      </section>
      <section class="card" aria-labelledby="learning-cgpa-title">
        <h2 id="learning-cgpa-title">CGPA calculator</h2>
        <p class="muted">Use the credits for each course. S = 10, A+ = 9, A = 8, B+ = 7, B = 6.</p>
        <form data-cgpa>
          <div data-grades></div>
          <div class="row">
            <button type="button" class="btn alt" data-add-course>Add course</button>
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
      attendanceResult.textContent = "Sessions attended must be between zero and the number of sessions held.";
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
  const grades = cgpaForm.querySelector("[data-grades]");
  const cgpaResult = cgpaForm.querySelector("output");
  const addCourse = cgpaForm.querySelector("[data-add-course]");
  function updateRemoveButtons() {
    for (const button of grades.querySelectorAll("[data-remove-course]")) {
      button.hidden = grades.childElementCount === 1;
    }
  }
  function addGradeRow(focus = false) {
    const row = document.createElement("div");
    row.className = "learning-grade-row";
    const gradeOptions = Array.from(GRADE_POINTS.keys(), (grade) => `<option>${grade}</option>`).join("");
    row.innerHTML = `
      <label>Grade <select name="grade" required>
        <option value="" selected disabled>Select grade</option>${gradeOptions}
      </select></label>
      <label>Credits <input class="input" name="credits" type="number" inputmode="decimal"
        min="0.01" max="1000" step="any" required></label>
      <button type="button" class="link" data-remove-course>Remove course</button>`;
    row.querySelector("[data-remove-course]").onclick = () => {
      row.remove();
      cgpaResult.textContent = "";
      updateRemoveButtons();
      addCourse.focus();
    };
    grades.append(row);
    cgpaResult.textContent = "";
    updateRemoveButtons();
    if (focus) row.querySelector("select").focus();
  }
  addGradeRow();
  addCourse.onclick = () => addGradeRow(true);
  cgpaForm.oninput = () => { cgpaResult.textContent = ""; };
  cgpaForm.onsubmit = (event) => {
    event.preventDefault();
    const courses = Array.from(grades.children, (row) => ({
      grade: row.querySelector("select").value,
      credits: row.querySelector("input").valueAsNumber,
    }));
    const result = calculateCgpa(courses);
    if (!result) {
      cgpaResult.textContent = "Select a grade and enter valid credits for each course.";
      return;
    }
    cgpaResult.innerHTML = `<strong>${result.value.toFixed(2)} / 10</strong><br>
      Based on ${Number(result.totalCredits.toFixed(6))} credits.`;
  };
}
