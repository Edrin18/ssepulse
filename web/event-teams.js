import { collection, doc, getDoc, getDocs, runTransaction, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { esc } from "./util.js";

const phoneField = `<label>Mobile number
  <input name="phone" class="input" type="tel" autocomplete="tel" maxlength="24" placeholder="10-digit mobile number" required>
</label><p class="muted small">Your number is shared only with the organizer or teammate after a request is accepted.</p>`;

function normalizePhone(value) {
  const input = value.trim().replace(/[\s()-]/g, "");
  if (/^[6-9]\d{9}$/.test(input)) return "+91" + input;
  if (/^\+[1-9]\d{7,14}$/.test(input)) return input;
  throw new Error("Enter a 10-digit Indian mobile number or a number with its country code.");
}

export function openEventTeams({ db, user, event, openModal, closeModal }) {
  const eventId = (event.automatic ? "auto_" : "manual_") + event.id;
  const teamList = collection(db, "eventTeams", eventId, "teams");
  const displayName = (user.displayName || "Student").slice(0, 100);
  const teamRef = (leader) => doc(teamList, leader);
  const requestRef = (leader, member) => doc(teamRef(leader), "requests", member);
  const contactRef = (leader, member) => doc(teamRef(leader), "contacts", member);
  const contactLink = (phone) => /^\+[1-9]\d{7,14}$/.test(phone ?? "")
    ? `<a class="link" href="tel:${esc(phone)}">${esc(phone)}</a>` : "Number unavailable";
  const myTeam = teamRef(user.uid);

  openModal(`<div class="row"><h2>Find teammates</h2><button type="button" class="link" data-close>Close</button></div>
    <p>${esc(event.title)}</p><div data-team-status role="status"></div><div data-team-content>Loading teams…</div>`, (modal) => {
    const content = modal.querySelector("[data-team-content]");
    const status = modal.querySelector("[data-team-status]");
    let busy = false;

    const joinForm = (team) => `<form data-join="${esc(team.id)}">
      ${phoneField}<button class="btn" type="submit">Request to join</button></form>`;

    async function load() {
      const snapshot = await getDocs(teamList);
      const teams = snapshot.docs.map((item) => ({ ...item.data(), id: item.id }))
        .sort((a, b) => (a.createdAt?.toMillis() ?? 0) - (b.createdAt?.toMillis() ?? 0) || a.id.localeCompare(b.id));
      const own = teams.find((team) => team.id === user.uid);
      const others = teams.filter((team) => team.id !== user.uid);
      const myRequests = await Promise.all(others.map(async (team) => {
        const request = await getDoc(requestRef(team.id, user.uid));
        const state = request.data()?.status;
        const phone = state === "accepted" ? (await getDoc(contactRef(team.id, team.id))).data()?.phone : "";
        return { team, state, phone };
      }));
      const incoming = own ? await getDocs(collection(myTeam, "requests")) : null;
      const organizerCards = await Promise.all((incoming?.docs ?? []).map(async (request) => {
        const { name, status: state } = request.data();
        const phone = state === "accepted" ? (await getDoc(contactRef(user.uid, request.id))).data()?.phone : "";
        return `<div class="card"><strong>${esc(name)}</strong>
          ${state === "pending" ? `<div class="row">
            <button class="btn" data-decision="accepted" data-member="${esc(request.id)}" ${own.acceptedCount >= own.membersNeeded ? "disabled" : ""}>Accept</button>
            <button class="btn alt" data-decision="declined" data-member="${esc(request.id)}">Decline</button></div>`
            : `<p class="small">${state === "accepted" ? contactLink(phone) : "Declined"}</p>`}</div>`;
      }));
      if (!content.isConnected) return;
      const otherCards = myRequests.filter(({ team, state }) => state || team.acceptedCount < team.membersNeeded).map(({ team, state, phone }) => {
        const spots = team.membersNeeded - team.acceptedCount;
        return `<div class="card"><strong>${esc(team.name)}’s team</strong>
          <p class="small muted">${spots} open ${spots === 1 ? "spot" : "spots"}</p>
          ${state === "accepted" ? `<p>Accepted · Contact ${contactLink(phone)}</p>`
            : state ? `<p>${state === "pending" ? "Request sent" : "Request declined"}</p>`
            : `<details><summary>Want to join this team?</summary>${joinForm(team)}</details>`}</div>`;
      });
      content.innerHTML = `${own ? `<h3>Your team</h3><p>${own.acceptedCount} of ${own.membersNeeded} teammate spots filled</p>
          ${organizerCards.join("") || '<p class="muted small">No join requests yet.</p>'}`
        : `<details><summary>I’m going · create a team</summary><form data-create>
          <label>How many teammates do you need?
            <input name="members" type="number" class="input" min="1" max="20" step="1" required>
          </label>${phoneField}<button type="submit" class="btn">Create team</button></form></details>`}
        <h3>Teams for this event</h3>${otherCards.join("") || '<p class="muted">No other open teams yet.</p>'}
        <button type="button" class="link" data-reload>Refresh</button>`;
    }

    async function act(action, success, button) {
      if (busy) return;
      busy = true;
      if (button) button.disabled = true;
      status.textContent = "";
      try {
        await action();
        status.textContent = success;
        await load();
      } catch (error) {
        status.textContent = error.code === "permission-denied"
          ? "Team matching is unavailable for this account. Contact the CampusPulse admin."
          : error.message || "Could not load team matching.";
      } finally {
        busy = false;
        if (button) button.disabled = false;
      }
    }

    modal.querySelector("[data-close]").onclick = closeModal;
    content.onsubmit = (submit) => {
      const form = submit.target;
      if (!form.matches("[data-create], [data-join]")) return;
      submit.preventDefault();
      const values = new FormData(form);
      act(async () => {
        const phone = normalizePhone(String(values.get("phone") ?? ""));
        const leader = form.dataset.join || user.uid;
        const ref = teamRef(leader);
        await runTransaction(db, async (transaction) => {
          const team = await transaction.get(ref);
          if (form.hasAttribute("data-create")) {
            const membersNeeded = Number(values.get("members"));
            if (!Number.isInteger(membersNeeded) || membersNeeded < 1 || membersNeeded > 20) throw new Error("Enter a number from 1 to 20.");
            if (team.exists()) throw new Error("You already have a team for this event.");
            transaction.set(ref, { name: displayName, membersNeeded, acceptedCount: 0, lastAcceptedUid: "", createdAt: serverTimestamp() });
          } else {
            const request = requestRef(leader, user.uid);
            if ((await transaction.get(request)).exists()) throw new Error("You already requested to join this team.");
            const data = team.data();
            if (!data || data.acceptedCount >= data.membersNeeded) throw new Error("That team is full. Refresh to see other teams.");
            transaction.set(request, { name: displayName, status: "pending", createdAt: serverTimestamp() });
          }
          transaction.set(contactRef(leader, user.uid), { phone });
        });
      }, form.hasAttribute("data-create") ? "Team created." : "Join request sent.", submit.submitter);
    };

    content.onclick = (click) => {
      const choice = click.target.closest("[data-decision]");
      const reload = click.target.closest("[data-reload]");
      if (reload) { act(async () => {}, "", reload); return; }
      if (!choice) return;
      const member = choice.dataset.member;
      const decision = choice.dataset.decision;
      act(() => runTransaction(db, async (transaction) => {
        const request = requestRef(user.uid, member);
        const state = (await transaction.get(request)).data()?.status;
        if (state !== "pending") throw new Error("This request has already been reviewed.");
        if (decision === "accepted") {
          const team = (await transaction.get(myTeam)).data();
          if (team.acceptedCount >= team.membersNeeded) throw new Error("Your team is already full.");
          transaction.update(myTeam, { acceptedCount: team.acceptedCount + 1, lastAcceptedUid: member });
        }
        transaction.update(request, { status: decision });
      }), decision === "accepted" ? "Teammate accepted." : "Request declined.", choice);
    };

    act(async () => {}, "");
  });
}
