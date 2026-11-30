"use strict";

document.addEventListener("DOMContentLoaded", () => {
  const entriesElement = document.querySelector("#guestbook-entries");
  const formElement = document.querySelector("#guestbook-form");
  const entryInput = document.querySelector("#guestbook-entry-content");
  const hostElement = document.querySelector("#guestbook-host-address");

  const renderEntries = (entries) => {
    entriesElement.replaceChildren();
    entries.forEach((entry) => {
      const paragraph = document.createElement("p");
      paragraph.textContent = entry;
      entriesElement.append(paragraph);
    });
  };

  const fetchEntries = async () => {
    try {
      const response = await fetch("/lrange/guestbook");
      if (response.ok) {
        renderEntries(await response.json());
      }
    } catch (error) {
      // The UI remains available while the application retries the data route.
    }
  };

  formElement.addEventListener("submit", async (event) => {
    event.preventDefault();
    const entry = entryInput.value.trim();
    if (entry) {
      await fetch(`/rpush/guestbook/${encodeURIComponent(entry)}`);
      entryInput.value = "";
      await fetchEntries();
    }
  });

  hostElement.textContent = window.location.href;
  fetchEntries();
  window.setInterval(fetchEntries, 1000);
});
