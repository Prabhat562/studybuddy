const form = document.getElementById("postForm");
const postList = document.getElementById("postList");

// Load and show all posts
async function loadPosts() {
  const res = await fetch("/api/posts");
  const posts = await res.json();

  postList.innerHTML = "";
  if (posts.length === 0) {
    postList.textContent = "No posts yet. Be the first!";
    return;
  }

  posts.forEach(post => {
    const div = document.createElement("div");
    div.className = "post";

    // textContent keeps user text safe from being run as code
    const title = document.createElement("h3");
    title.textContent = post.name + " (" + post.scholarNo + ")";

    const skills = document.createElement("p");
    skills.textContent = "Skills: " + post.skills;

    const looking = document.createElement("p");
    looking.textContent = "Looking for: " + post.lookingFor;

    const contact = document.createElement("p");
    contact.textContent = "Contact: " + post.contact;

    div.append(title, skills, looking, contact);
    postList.appendChild(div);
  });
}

// Send a new post to the backend
form.addEventListener("submit", async (e) => {
  e.preventDefault();

  const data = {
    name: document.getElementById("name").value,
    scholarNo: document.getElementById("scholarNo").value,
    skills: document.getElementById("skills").value,
    lookingFor: document.getElementById("lookingFor").value,
    contact: document.getElementById("contact").value
  };

  const res = await fetch("/api/posts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });

  if (res.ok) {
    form.reset();
    loadPosts();
  } else {
    alert("Something went wrong. Please check all fields.");
  }
});

loadPosts();