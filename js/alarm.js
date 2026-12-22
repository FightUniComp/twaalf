// Runs in a worker. See sleep.js.
onmessage = ({ data: [id, ms] }) => setTimeout(() => postMessage(id), ms);
