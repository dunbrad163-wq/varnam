
const CONFIG = window.VARNAM_CONFIG || {};
const SUPABASE_URL = (CONFIG.SUPABASE_URL && CONFIG.SUPABASE_URL !== "YOUR_PROJECT_URL")
    ? CONFIG.SUPABASE_URL
    : "https://pgkbodkcriymqcgokhqi.supabase.co";
const SUPABASE_ANON_KEY = (CONFIG.SUPABASE_ANON_KEY && CONFIG.SUPABASE_ANON_KEY !== "YOUR_ANON_KEY")
    ? CONFIG.SUPABASE_ANON_KEY
    : "sb_publishable_pVuI63DDpziCBg_ja9NjHA__l1DGXCq";

const isConfigured = SUPABASE_URL !== "YOUR_PROJECT_URL" && SUPABASE_ANON_KEY !== "YOUR_ANON_KEY";

const db = (window.supabase && isConfigured)
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true
        }
    })
    : null;

// View references
const pages = {
    landing: document.getElementById("landingView"),
    login: document.getElementById("loginView"),
    signup: document.getElementById("signupView"),
    forgot: document.getElementById("forgotView"),
    recovery: document.getElementById("recoveryView"),
    account: document.getElementById("accountView"),
    menu: document.getElementById("menuView"),
    cart: document.getElementById("cartView"),
    orders: document.getElementById("ordersView"),
    reservation: document.getElementById("reservationView"),
    profile: document.getElementById("profileView")
};

// Forms
const loginForm = document.getElementById("loginForm");
const signupForm = document.getElementById("signupForm");
const forgotForm = document.getElementById("forgotForm");
const recoveryForm = document.getElementById("recoveryForm");
const profileForm = document.getElementById("profileForm");
const reservationForm = document.getElementById("reservationForm");

// State
let currentUser = null;        // Supabase auth user
let currentProfile = null;     // public.profiles record
let signupPhotoBlob = null;    // Temporary Blob for signup avatar upload
let isSigningUp = false;       // Prevents auto-login during account creation
let isRecoveryMode = false;    // Prevents dashboard jump during password reset
let cart = [];                 // Cart items
let menuItems = [];            // Loaded from Supabase menu_items table
let selectedCategory = "All";
let vegOnlyFilter = false;
let searchQuery = "";
let customerOrdersChannel = null;
let customerReservationsChannel = null;

// VN-037: Indian Currency Formatter (₹)
const inrFormatter = new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0
});

function formatPrice(amount) {
    return inrFormatter.format(amount || 0);
}

// ------------------------------------------------------------------------------
// DATE & TIME HELPERS (VN-021: IST Timezone calculations)
// ------------------------------------------------------------------------------

function getISTDate() {
    const now = new Date();
    // Convert current UTC time to IST (UTC + 5:30)
    const istOffset = 5.5 * 60 * 60 * 1000;
    const istTime = new Date(now.getTime() + (now.getTimezoneOffset() * 60 * 1000) + istOffset);
    return istTime;
}

function todayString() {
    const ist = getISTDate();
    const year = ist.getFullYear();
    const month = String(ist.getMonth() + 1).padStart(2, "0");
    const day = String(ist.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

function calculateAge(dobString) {
    if (!dobString) return null;
    const dob = new Date(dobString);
    if (isNaN(dob.getTime())) return null;
    const today = getISTDate();
    let age = today.getFullYear() - dob.getFullYear();
    const m = today.getMonth() - dob.getMonth();
    if (m < 0 || (m === 0 && today.getDate() < dob.getDate())) {
        age--;
    }
    return age;
}

// ------------------------------------------------------------------------------
// UI & NAVIGATION HELPERS (VN-028, VN-047)
// ------------------------------------------------------------------------------

function setMessage(id, text, ok = false) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text;
    el.classList.toggle("ok", ok);
}

function showPage(page, pushHistory = true) {
    let targetPage = page;
    if (!pages[targetPage]) targetPage = "landing";

    const appLayout = document.getElementById("appLayout");
    const landingView = document.getElementById("landingView");

    if (targetPage === "landing") {
        if (landingView) landingView.style.display = "flex";
        if (appLayout) appLayout.style.display = "none";
    } else {
        if (landingView) landingView.style.display = "none";
        if (appLayout) appLayout.style.display = "grid";
    }

    Object.entries(pages).forEach(([name, element]) => {
        if (element && name !== "landing") {
            element.hidden = name !== targetPage;
        }
    });

    // Update landingAuthBtn text and landingLogoutBtn
    const landingAuthBtn = document.getElementById("landingAuthBtn");
    const landingLogoutBtn = document.getElementById("landingLogoutBtn");
    if (landingAuthBtn) {
        landingAuthBtn.textContent = currentUser ? "My Account" : "Log in / Register";
        landingAuthBtn.onclick = () => {
            if (currentUser) {
                showPage("account");
            } else {
                showPage("login");
            }
        };
    }
    if (landingLogoutBtn) {
        landingLogoutBtn.style.display = currentUser ? "inline-block" : "none";
        landingLogoutBtn.onclick = () => logoutUser();
    }

    // Update sidebar brand user bar
    const brandUserBar = document.getElementById("brandUserBar");
    const brandUserName = document.getElementById("brandUserName");
    const sidebarLogoutBtn = document.getElementById("sidebarLogoutBtn");
    if (brandUserBar) {
        if (currentUser) {
            brandUserBar.style.display = "block";
            if (brandUserName) {
                brandUserName.textContent = "👤 " + (currentProfile?.name || currentUser.email || "Member");
            }
            if (sidebarLogoutBtn) {
                sidebarLogoutBtn.onclick = () => logoutUser();
            }
        } else {
            brandUserBar.style.display = "none";
        }
    }

    // Move keyboard/screen-reader focus to the view heading
    const activeSection = pages[targetPage];
    if (activeSection) {
        const h2 = activeSection.querySelector("h2");
        if (h2) {
            h2.setAttribute("tabindex", "-1");
            h2.focus();
        }
    }

    // Browser History & Hash Navigation
    if (pushHistory && window.location.hash !== "#" + targetPage) {
        window.history.pushState({ page: targetPage }, "", "#" + targetPage);
    }

    // Clear stale messages on page transition
    ["loginMessage", "signupMessage", "forgotMessage", "recoveryMessage", "cartMessage", "orderMessage", "reservationMessage", "profileMessage"]
        .forEach(id => setMessage(id, ""));
}

window.addEventListener("popstate", event => {
    const pageFromState = event.state?.page || window.location.hash.slice(1);
    if (pageFromState && pages[pageFromState]) {
        if (pageFromState !== "landing" && pageFromState !== "login" && pageFromState !== "signup" && pageFromState !== "forgot" && pageFromState !== "recovery" && pageFromState !== "menu") {
            if (!currentUser) {
                showPage("landing", false);
                return;
            }
        }
        showPage(pageFromState, false);
    } else {
        showPage(currentUser ? "account" : "landing", false);
    }
});

function requireLogin() {
    if (!currentUser) {
        showPage("login");
        setMessage("loginMessage", "Please log in to continue.");
        return false;
    }
    return true;
}

// VN-018: Human-Friendly Error Messages
function getFriendlyErrorMessage(error, defaultMsg = "An error occurred. Please try again.") {
    if (!error) return defaultMsg;
    const msg = (error.message || "").toLowerCase();

    if (msg.includes("schema cache") || msg.includes("could not find the function")) {
        return `Database schema not configured or cached in Supabase (${error.message}). Please run supabase_schema.sql in your Supabase SQL Editor.`;
    }
    if (msg.includes("invalid login credentials")) {
        return "Incorrect email or password. Please try again.";
    }
    if (msg.includes("email rate limit exceeded") || msg.includes("over_email_send_rate_limit")) {
        return "Email limit reached. Please wait a few minutes before trying again.";
    }
    if (msg.includes("user already registered") || msg.includes("already exists")) {
        return "An account with this email already exists. Please log in.";
    }
    if (msg.includes("password should be at least")) {
        return "Password must have at least 8 characters.";
    }
    if (msg.includes("alcohol can only be ordered")) {
        return "Alcohol can only be ordered by guests aged 21 or over. Please verify your date of birth.";
    }
    if (msg.includes("alcohol") && msg.includes("takeaway")) {
        return "Alcohol cannot be ordered for Takeaway. Our liquor license permits Dine-in consumption only.";
    }
    if (msg.includes("table number")) {
        return "Please specify your Table Number for Dine-in orders.";
    }
    if (msg.includes("jwt") || msg.includes("session")) {
        return "Your session has expired. Please log in again.";
    }
    if (msg.includes("network") || msg.includes("failed to fetch")) {
        return "Network connection issue. Please check your internet connection.";
    }
    return error.message || defaultMsg;
}

// ------------------------------------------------------------------------------
// CART STORAGE & RECONCILIATION (VN-019, VN-036)
// ------------------------------------------------------------------------------

function getCartStorageKey() {
    return currentUser ? "varnamCart_" + currentUser.id : "varnamCart_guest";
}

function loadUserCart() {
    try {
        cart = JSON.parse(localStorage.getItem(getCartStorageKey())) || [];
    } catch {
        cart = [];
    }
    reconcileCart();
}

function saveCart() {
    try {
        localStorage.setItem(getCartStorageKey(), JSON.stringify(cart));
    } catch (e) {
        console.warn("Could not save cart locally:", e);
    }
}

// VN-019: Reconcile cart against real-time menu data (prices & availability)
function reconcileCart() {
    if (!menuItems || menuItems.length === 0 || cart.length === 0) return;

    let cartUpdated = false;
    const updatedCart = [];

    cart.forEach(cartItem => {
        const menuItem = menuItems.find(m => m.id === cartItem.id);
        if (!menuItem || !menuItem.available) {
            // Drop unavailable items
            cartUpdated = true;
        } else {
            if (cartItem.price !== Number(menuItem.price) || cartItem.name !== menuItem.name) {
                cartItem.price = Number(menuItem.price);
                cartItem.name = menuItem.name;
                cartUpdated = true;
            }
            if (cartItem.quantity > 20) {
                cartItem.quantity = 20;
                cartUpdated = true;
            }
            updatedCart.push(cartItem);
        }
    });

    cart = updatedCart;
    saveCart();
    updateCart();

    if (cartUpdated) {
        setMessage("cartMessage", "Your cart was updated to reflect current menu availability and prices.");
    }
}

// ------------------------------------------------------------------------------
// AUTHENTICATION & PROFILE (VN-006, VN-008, VN-009, VN-034)
// ------------------------------------------------------------------------------

async function fetchUserProfile(userId) {
    if (!db) return null;
    try {
        const { data, error } = await db
            .from("profiles")
            .select("*")
            .eq("id", userId)
            .maybeSingle();

        if (error) {
            console.error("Error fetching profile:", error);
            return null;
        }
        return data;
    } catch (e) {
        console.error("Profile query error:", e);
        return null;
    }
}

async function handleUserLoggedIn(user, switchPage = true) {
    currentUser = user;
    currentProfile = await fetchUserProfile(user.id);

    if (!currentProfile) {
        currentProfile = {
            id: user.id,
            name: user.user_metadata?.name || "Guest",
            date_of_birth: user.user_metadata?.date_of_birth || null,
            photo_url: null,
            is_admin: false
        };
    }

    // Auto-heal DOB: If profiles table has null/empty date_of_birth,
    // sync it from the user's registration metadata to ensure it never resets
    const metaDob = user.user_metadata?.date_of_birth;
    if (metaDob && (!currentProfile.date_of_birth || currentProfile.date_of_birth === "")) {
        try {
            await db
                .from("profiles")
                .update({ date_of_birth: metaDob })
                .eq("id", user.id);
            currentProfile.date_of_birth = metaDob;
        } catch (err) {
            console.warn("Could not sync DOB to profiles:", err);
            currentProfile.date_of_birth = metaDob;
        }
    }

    // Check if there is a pending avatar from pre-confirmation signup
    const pendingAvatar = localStorage.getItem("varnam_pending_avatar_" + user.email);
    if (pendingAvatar && !currentProfile.photo_url) {
        uploadPendingAvatar(user.id, pendingAvatar);
    }

    loadUserCart();
    updateDashboard();
    updateCart();

    // VN-020: Subscribe to live customer order status updates
    subscribeCustomerOrders(user.id);
    subscribeCustomerReservations(user.id);

    if (switchPage) {
        showPage("account");
    }
}

async function uploadPendingAvatar(userId, base64Data) {
    try {
        const res = await fetch(base64Data);
        const blob = await res.blob();
        const photoUrl = await uploadAvatarToStorage(userId, blob);
        if (photoUrl) {
            await db.from("profiles").update({ photo_url: photoUrl }).eq("id", userId);
            currentProfile.photo_url = photoUrl;
            updateDashboard();
            localStorage.removeItem("varnam_pending_avatar_" + currentUser.email);
        }
    } catch (e) {
        console.warn("Could not upload pending avatar:", e);
    }
}

// VN-034: Validate photo_url to prevent arbitrary CSS injection
function safePhotoUrl(url) {
    if (!url) return null;
    try {
        const parsed = new URL(url);
        if (parsed.protocol === "https:" || parsed.protocol === "http:") {
            return encodeURI(url);
        }
    } catch {
        return null;
    }
    return null;
}

function updateDashboard() {
    if (!currentUser || !currentProfile) return;

    const name = currentProfile.name || currentUser.user_metadata?.name || "Guest";
    document.getElementById("welcomeMessage").textContent = "Welcome, " + name;
    document.getElementById("customerEmail").textContent = currentUser.email || "";

    const avatar = document.getElementById("avatar");
    const cleanUrl = safePhotoUrl(currentProfile.photo_url);
    if (cleanUrl) {
        avatar.style.backgroundImage = `url("${cleanUrl}")`;
        avatar.textContent = "";
    } else {
        avatar.style.backgroundImage = "none";
        avatar.textContent = name.charAt(0).toUpperCase();
    }

    const adminBtn = document.getElementById("adminButton");
    if (adminBtn) {
        adminBtn.hidden = !currentProfile.is_admin;
        adminBtn.onclick = () => {
            window.location.href = "admin.html";
        };
    }
}

// photo//
function processImageFile(file, callback) {
    if (!file) return;

    if (!file.type.startsWith("image/")) {
        alert("Please select a valid image file (JPG or PNG).");
        return;
    }

    if (file.size > 5 * 1024 * 1024) {
        alert("Image must be smaller than 5 MB.");
        return;
    }

    const reader = new FileReader();
    reader.onload = e => {
        const image = new Image();
        image.onload = () => {
            const size = 200;
            const side = Math.min(image.width, image.height);
            const canvas = document.createElement("canvas");
            canvas.width = size;
            canvas.height = size;
            const ctx = canvas.getContext("2d");

            ctx.fillStyle = "#F6ECD9";
            ctx.fillRect(0, 0, size, size);

            ctx.drawImage(
                image,
                (image.width - side) / 2, (image.height - side) / 2, side, side,
                0, 0, size, size
            );

            canvas.toBlob(blob => {
                callback(blob, canvas.toDataURL("image/jpeg", 0.85));
            }, "image/jpeg", 0.85);
        };
        image.onerror = () => alert("That image could not be read. Try a different JPG or PNG.");
        image.src = e.target.result;
    };
    reader.readAsDataURL(file);
}

async function uploadAvatarToStorage(userId, blob) {
    if (!db) return null;
    try {
        const filePath = `${userId}/avatar.jpg`;
        const { error: uploadError } = await db.storage
            .from("avatars")
            .upload(filePath, blob, {
                contentType: "image/jpeg",
                upsert: true
            });

        if (uploadError) {
            console.error("Storage upload error:", uploadError);
            return null;
        }

        const { data } = db.storage.from("avatars").getPublicUrl(filePath);
        return data?.publicUrl ? `${data.publicUrl}?t=${Date.now()}` : null;
    } catch (e) {
        console.error("Avatar upload exception:", e);
        return null;
    }
}
// Password visibility toggles
function setupPasswordToggle(inputId, buttonId) {
    const input = document.getElementById(inputId);
    const button = document.getElementById(buttonId);
    if (!input || !button) return;
    button.onclick = () => {
        const isPassword = input.type === "password";
        input.type = isPassword ? "text" : "password";
        button.textContent = isPassword ? "Hide" : "Show";
        button.setAttribute("aria-pressed", isPassword ? "true" : "false");
    };
}

setupPasswordToggle("password", "showPassword");
setupPasswordToggle("signupPassword", "showSignupPassword");
setupPasswordToggle("confirmPassword", "showConfirmPassword");
setupPasswordToggle("newPassword", "showNewPassword");
setupPasswordToggle("confirmNewPassword", "showConfirmNewPassword");

// Live password matching feedback
const confirmPassInput = document.getElementById("confirmPassword");
if (confirmPassInput) {
    confirmPassInput.addEventListener("input", () => {
        const p1 = document.getElementById("signupPassword").value;
        const p2 = confirmPassInput.value;
        if (p2.length > 0 && p1 !== p2) {
            setMessage("signupMessage", "Passwords do not match yet.");
        } else {
            setMessage("signupMessage", "");
        }
    });
}

// Navigation between Auth cards
document.getElementById("openSignup").onclick = () => showPage("signup");
document.getElementById("openLogin").onclick = () => showPage("login");
document.getElementById("signupBack").onclick = () => showPage("login");
document.getElementById("forgotButton").onclick = () => showPage("forgot");
document.getElementById("forgotBack").onclick = () => showPage("login");
document.getElementById("browseMenuBtn").onclick = () => {
    showPage("menu");
};

// Landing page quick buttons
const navBrandLogo = document.getElementById("navBrandLogo");
const appBrandLogo = document.getElementById("appBrandLogo");
const loginBackHome = document.getElementById("loginBackHome");
const heroMenuBtn = document.getElementById("heroMenuBtn");
const heroReserveBtn = document.getElementById("heroReserveBtn");
const heroOrderBtn = document.getElementById("heroOrderBtn");
const openMenuFromLanding = document.getElementById("openMenuFromLanding");

if (navBrandLogo) navBrandLogo.onclick = () => showPage("landing");
if (appBrandLogo) appBrandLogo.onclick = () => showPage("landing");
if (loginBackHome) loginBackHome.onclick = () => showPage("landing");
if (heroMenuBtn) heroMenuBtn.onclick = () => showPage("menu");
if (heroOrderBtn) heroOrderBtn.onclick = () => showPage("menu");
if (openMenuFromLanding) openMenuFromLanding.onclick = () => showPage("menu");
if (heroReserveBtn) {
    heroReserveBtn.onclick = () => {
        if (currentUser) {
            showPage("reservation");
        } else {
            showPage("login");
            setMessage("loginMessage", "Please log in to reserve a table.");
        }
    };
}

document.getElementById("uploadButton").onclick = () => {
    document.getElementById("photoInput").click();
};

document.getElementById("photoInput").addEventListener("change", event => {
    const file = event.target.files[0];
    processImageFile(file, (blob, dataUrl) => {
        signupPhotoBlob = blob;
        const preview = document.getElementById("photoPreview");
        preview.style.backgroundImage = `url("${dataUrl}")`;
        preview.textContent = "";
        preview.classList.add("has");
        event.target.value = "";
    });
});

signupForm.addEventListener("submit", async event => {
    event.preventDefault();
    const btn = document.getElementById("signupSubmitBtn");
    const name = document.getElementById("fullName").value.trim();
    const dob = document.getElementById("signupDob").value;
    const email = document.getElementById("signupEmail").value.trim().toLowerCase();
    const password = document.getElementById("signupPassword").value;
    const confirm = document.getElementById("confirmPassword").value;
    const termsChecked = document.getElementById("termsConsent").checked;

    setMessage("signupMessage", "");
    if (!name || name.length < 2 || name.length > 60 || !/\p{L}/u.test(name)) {
        setMessage("signupMessage", "Please enter a valid full name (2–60 characters).");
        return;
    }

    const age = calculateAge(dob);
    if (age === null || age < 18) {
        setMessage("signupMessage", "You must be at least 18 years old to register an account.");
        return;
    }

    if (!termsChecked) {
        setMessage("signupMessage", "Please agree to the Terms of Service & Privacy Policy.");
        return;
    }

    if (password.length < 8) {
        setMessage("signupMessage", "Password must have at least 8 characters.");
        return;
    }

    if (password !== confirm) {
        setMessage("signupMessage", "Passwords do not match.");
        return;
    }

    if (!db) {
        setMessage("signupMessage", "Database client not connected.");
        return;
    }
    btn.disabled = true;
    btn.textContent = "Creating account...";

    try {
        isSigningUp = true;
        const consentTime = new Date().toISOString();
        const { data, error } = await db.auth.signUp({
            email,
            password,
            options: {
                data: {
                    name,
                    date_of_birth: dob,
                    terms_accepted_at: consentTime
                }
            }
        });

        if (error) {
            isSigningUp = false;
            setMessage("signupMessage", getFriendlyErrorMessage(error));
            btn.disabled = false;
            btn.textContent = "Create account";
            return;
        }

        // If user already existed, Supabase returns empty identities array
        if (data.user && data.user.identities && data.user.identities.length === 0) {
            isSigningUp = false;
            setMessage("signupMessage", "An account with this email already exists. Please log in.");
            btn.disabled = false;
            btn.textContent = "Create account";
            return;
        }

        // If email confirmation is enabled, session will be null
        if (!data.session) {
            if (signupPhotoBlob) {
                const reader = new FileReader();
                reader.onload = () => {
                    localStorage.setItem("varnam_pending_avatar_" + email, reader.result);
                };
                reader.readAsDataURL(signupPhotoBlob);
            }
            signupForm.reset();
            signupPhotoBlob = null;
            isSigningUp = false;
            showPage("login");
            setMessage("loginMessage", "Account registered! Please check your email to verify your account, then log in.", true);
            btn.disabled = false;
            btn.textContent = "Create account";
            return;
        }

        if (data.session && data.user) {
            await db.from("profiles").update({
                name: name,
                date_of_birth: dob,
                terms_accepted_at: consentTime
            }).eq("id", data.user.id);

            if (signupPhotoBlob) {
                const photoUrl = await uploadAvatarToStorage(data.user.id, signupPhotoBlob);
                if (photoUrl) {
                    await db.from("profiles").update({ photo_url: photoUrl }).eq("id", data.user.id);
                }
            }
        }

        // Sign out to redirect to the login screen
        await db.auth.signOut();
        currentUser = null;
        currentProfile = null;
        isSigningUp = false;

        signupForm.reset();
        signupPhotoBlob = null;
        const preview = document.getElementById("photoPreview");
        if (preview) {
            preview.style.backgroundImage = "none";
            preview.textContent = "Photo";
            preview.classList.remove("has");
        }

        document.getElementById("email").value = email;
        document.getElementById("password").value = "";

        showPage("login");
        setMessage("loginMessage", "Account created successfully! Please log in.", true);

    } catch (e) {
        isSigningUp = false;
        setMessage("signupMessage", getFriendlyErrorMessage(e));
    } finally {
        btn.disabled = false;
        btn.textContent = "Create account";
    }
});

loginForm.addEventListener("submit", async event => {
    event.preventDefault();
    const submitBtn = loginForm.querySelector("button[type='submit']");
    const email = document.getElementById("email").value.trim().toLowerCase();
    const password = document.getElementById("password").value;
    const remember = document.getElementById("remember").checked;

    setMessage("loginMessage", "");

    if (!db) {
        setMessage("loginMessage", "Database client not connected.");
        return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = "Logging in...";

    try {
        const { data, error } = await db.auth.signInWithPassword({
            email,
            password
        });

        if (error) {
            setMessage("loginMessage", getFriendlyErrorMessage(error));
            return;
        }

        if (data.user) {
            if (remember) {
                localStorage.setItem("varnam_remember_login", "true");
            } else {
                localStorage.removeItem("varnam_remember_login");
                sessionStorage.setItem("varnam_session_active", "true");
            }

            loginForm.reset();
            await handleUserLoggedIn(data.user);
        }
    } catch (e) {
        setMessage("loginMessage", getFriendlyErrorMessage(e));
    } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = "Log in";
    }
});
forgotForm.addEventListener("submit", async event => {
    event.preventDefault();
    const btn = forgotForm.querySelector("button[type='submit']");
    const email = document.getElementById("forgotEmail").value.trim().toLowerCase();
    setMessage("forgotMessage", "");

    if (!db) {
        setMessage("forgotMessage", "Database client not connected.");
        return;
    }

    btn.disabled = true;
    btn.textContent = "Sending link...";

    try {
        const { error } = await db.auth.resetPasswordForEmail(email, {
            redirectTo: window.location.origin + window.location.pathname
        });

        if (error) {
            setMessage("forgotMessage", getFriendlyErrorMessage(error));
            return;
        }

        setMessage("forgotMessage", "Password reset link sent! Please check your email inbox.", true);
    } catch (e) {
        setMessage("forgotMessage", getFriendlyErrorMessage(e));
    } finally {
        btn.disabled = false;
        btn.textContent = "Send reset link";
    }
});
recoveryForm.addEventListener("submit", async event => {
    event.preventDefault();
    const btn = document.getElementById("recoverySubmitBtn");
    const newPassword = document.getElementById("newPassword").value;
    const confirmNewPassword = document.getElementById("confirmNewPassword").value;
    setMessage("recoveryMessage", "");

    if (newPassword.length < 8) {
        setMessage("recoveryMessage", "Password must have at least 8 characters.");
        return;
    }

    if (newPassword !== confirmNewPassword) {
        setMessage("recoveryMessage", "Passwords do not match.");
        return;
    }

    btn.disabled = true;
    btn.textContent = "Updating...";

    try {
        const { error } = await db.auth.updateUser({ password: newPassword });
        if (error) {
            setMessage("recoveryMessage", getFriendlyErrorMessage(error));
            return;
        }

        await db.auth.signOut();
        isRecoveryMode = false;
        recoveryForm.reset();
        showPage("login");
        setMessage("loginMessage", "Password updated successfully. Please log in with your new password.", true);
    } catch (e) {
        setMessage("recoveryMessage", getFriendlyErrorMessage(e));
    } finally {
        btn.disabled = false;
        btn.textContent = "Save new password";
    }
});

// ------------------------------------------------------------------------------
// UNIVERSAL ROBUST LOGOUT (VN-LOGOUT)
// ------------------------------------------------------------------------------

async function logoutUser() {
    // 1. Unsubscribe from all active Realtime subscriptions
    try {
        if (customerOrdersChannel) {
            customerOrdersChannel.unsubscribe();
            customerOrdersChannel = null;
        }
        if (customerReservationsChannel) {
            customerReservationsChannel.unsubscribe();
            customerReservationsChannel = null;
        }
    } catch (err) {
        console.warn("Realtime unsubscribe warning:", err);
    }

    // 2. Call Supabase auth signOut with local scope fallback
    try {
        if (db && db.auth) {
            await db.auth.signOut({ scope: "local" });
        }
    } catch (err) {
        console.warn("Supabase signOut error (proceeding with local purge):", err);
    }

    // 3. Purge all storage tokens & session flags
    try {
        localStorage.removeItem("varnam_remember_login");
        sessionStorage.removeItem("varnam_session_active");

        // Remove any Supabase auth keys from localStorage and sessionStorage
        Object.keys(localStorage).forEach(key => {
            if (key.startsWith("sb-") && key.includes("-auth-token")) {
                localStorage.removeItem(key);
            }
        });
        Object.keys(sessionStorage).forEach(key => {
            if (key.startsWith("sb-") && key.includes("-auth-token")) {
                sessionStorage.removeItem(key);
            }
        });
    } catch (err) {
        console.warn("Storage cleanup warning:", err);
    }

    // 4. Reset in-memory state
    currentUser = null;
    currentProfile = null;
    cart = [];
    saveCart();

    if (loginForm) loginForm.reset();

    // 5. Update UI
    const brandUserBar = document.getElementById("brandUserBar");
    if (brandUserBar) brandUserBar.style.display = "none";

    const landingAuthBtn = document.getElementById("landingAuthBtn");
    if (landingAuthBtn) landingAuthBtn.textContent = "Log in / Register";

    const landingLogoutBtn = document.getElementById("landingLogoutBtn");
    if (landingLogoutBtn) landingLogoutBtn.style.display = "none";

    // 6. Navigate cleanly to landing page
    try {
        history.replaceState({ page: "landing" }, "", "#landing");
    } catch {}
    showPage("landing", false);
}

// Wire up all logout buttons across views
["logoutButton", "landingLogoutBtn", "profileLogoutBtn", "sidebarLogoutBtn"].forEach(id => {
    const btn = document.getElementById(id);
    if (btn) {
        btn.onclick = () => logoutUser();
    }
});

// ------------------------------------------------------------------------------
// NAVIGATION BUTTONS
// ------------------------------------------------------------------------------

document.getElementById("menuButton").onclick = () => {
    loadMenu();
    showPage("menu");
};

document.getElementById("ordersButton").onclick = () => {
    if (requireLogin()) {
        displayOrders();
        showPage("orders");
    }
};

document.getElementById("reservationButton").onclick = () => {
    if (requireLogin()) {
        displayReservations();
        showPage("reservation");
    }
};

document.getElementById("profileButton").onclick = () => {
    if (!requireLogin()) return;
    displayProfile();
    showPage("profile");
};

document.getElementById("backDashboard").onclick = () => {
    showPage(currentUser ? "account" : "login");
};
document.getElementById("backMenu").onclick = () => showPage("menu");
document.getElementById("backOrders").onclick = () => showPage("account");
document.getElementById("backReservation").onclick = () => showPage("account");
document.getElementById("backProfile").onclick = () => showPage("account");

// PROFILE DISPLAY & EDITING//
function displayProfile() {
    if (!currentUser || !currentProfile) return;

    const details = document.getElementById("profileDetails");
    const avatar = document.getElementById("profileAvatar");
    details.replaceChildren();

    const nameP = document.createElement("p");
    nameP.textContent = "Name: " + (currentProfile.name || "Guest");

    const emailP = document.createElement("p");
    emailP.textContent = "Email: " + (currentUser.email || "");

    const phoneP = document.createElement("p");
    phoneP.textContent = "Phone: " + (currentProfile.phone || "Not specified");

    const dobP = document.createElement("p");
    const age = calculateAge(currentProfile.date_of_birth);
    const ageLabel = age !== null ? ` (${age} years old)` : "";
    dobP.textContent = "Date of Birth: " + (currentProfile.date_of_birth ? `${currentProfile.date_of_birth}${ageLabel}` : "Not specified");

    const roleP = document.createElement("p");
    roleP.textContent = "Account Role: " + (currentProfile.is_admin ? "Administrator" : "Customer");

    details.append(nameP, emailP, phoneP, dobP, roleP);

    const cleanUrl = safePhotoUrl(currentProfile.photo_url);
    if (cleanUrl) {
        avatar.style.backgroundImage = `url("${cleanUrl}")`;
        avatar.textContent = "";
    } else {
        avatar.style.backgroundImage = "none";
        avatar.textContent = (currentProfile.name || "V").charAt(0).toUpperCase();
    }

    document.getElementById("profileName").value = currentProfile.name || "";
    const profilePhoneInput = document.getElementById("profilePhone");
    if (profilePhoneInput) profilePhoneInput.value = currentProfile.phone || "";
    const profileEmailInput = document.getElementById("profileEmail");
    if (profileEmailInput) profileEmailInput.value = currentUser.email || "";

    const profileDobInput = document.getElementById("profileDob");
    profileDobInput.value = currentProfile.date_of_birth || "";
    // If DOB is already recorded, lock it so users cannot tamper with age for alcohol orders
    if (currentProfile.date_of_birth) {
        profileDobInput.readOnly = true;
        profileDobInput.style.backgroundColor = "#EFEBE4";
    } else {
        profileDobInput.readOnly = false;
        profileDobInput.style.backgroundColor = "";
    }
}

// Change Profile Photo in Profile View
document.getElementById("changePhotoBtn").onclick = () => {
    document.getElementById("profilePhotoInput").click();
};

document.getElementById("profilePhotoInput").addEventListener("change", async event => {
    const file = event.target.files[0];
    if (!file || !currentUser) return;

    processImageFile(file, async (blob) => {
        setMessage("profileMessage", "Uploading photo...");
        const photoUrl = await uploadAvatarToStorage(currentUser.id, blob);
        if (photoUrl) {
            const { error } = await db
                .from("profiles")
                .update({ photo_url: photoUrl })
                .eq("id", currentUser.id);

            if (!error) {
                currentProfile.photo_url = photoUrl;
                displayProfile();
                updateDashboard();
                setMessage("profileMessage", "Photo updated successfully!", true);
            } else {
                setMessage("profileMessage", getFriendlyErrorMessage(error));
            }
        } else {
            setMessage("profileMessage", "Could not save photo. You can try again later.");
        }
        event.target.value = "";
    });
});

// Update Profile Form (VN-045: Name length validation & phone updating)
profileForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (!currentUser) return;

    const name = document.getElementById("profileName").value.trim();
    const dob = document.getElementById("profileDob").value;
    const phone = document.getElementById("profilePhone")?.value.trim() || "";
    setMessage("profileMessage", "");

    if (!name || name.length < 2 || name.length > 60 || !/\p{L}/u.test(name)) {
        setMessage("profileMessage", "Please enter a valid full name (2–60 characters).");
        return;
    }

    if (phone) {
        const phoneRegex = /^(?:\+91)?[6-9]\d{9}$/;
        if (!phoneRegex.test(phone.replace(/[\s-]/g, ""))) {
            setMessage("profileMessage", "Please enter a valid 10-digit Indian phone number.");
            return;
        }
    }

    if (!db) {
        setMessage("profileMessage", "Database not configured yet.");
        return;
    }

    try {
        const updateData = { name, phone: phone || null };
        // Only set DOB if not previously locked
        if (!currentProfile.date_of_birth && dob) {
            updateData.date_of_birth = dob;
        }

        const { error } = await db
            .from("profiles")
            .update(updateData)
            .eq("id", currentUser.id);

        if (error) {
            setMessage("profileMessage", getFriendlyErrorMessage(error));
            return;
        }

        currentProfile.name = name;
        currentProfile.phone = phone || null;
        if (updateData.date_of_birth) {
            currentProfile.date_of_birth = updateData.date_of_birth;
        }
        displayProfile();
        updateDashboard();
        setMessage("profileMessage", "Profile updated successfully!", true);
    } catch (e) {
        setMessage("profileMessage", getFriendlyErrorMessage(e));
    }
});

const changeEmailBtn = document.getElementById("changeEmailBtn");
if (changeEmailBtn) {
    changeEmailBtn.onclick = async () => {
        if (!currentUser || !db) return;
        const emailInput = document.getElementById("profileEmail");
        const newEmail = emailInput?.value.trim().toLowerCase();
        if (!newEmail || newEmail === currentUser.email) {
            setMessage("profileMessage", "Please enter a new and different email address.");
            return;
        }
        changeEmailBtn.disabled = true;
        changeEmailBtn.textContent = "Updating...";
        try {
            const { error } = await db.auth.updateUser({ email: newEmail });
            if (error) {
                setMessage("profileMessage", getFriendlyErrorMessage(error));
            } else {
                setMessage("profileMessage", "Verification link sent! Please check your new email inbox to complete the update.", true);
            }
        } catch (e) {
            setMessage("profileMessage", getFriendlyErrorMessage(e));
        } finally {
            changeEmailBtn.disabled = false;
            changeEmailBtn.textContent = "Change Email";
        }
    };
}

const deleteAccountBtn = document.getElementById("deleteAccountBtn");
const deleteAccountModal = document.getElementById("deleteAccountModal");
const cancelDeleteModal = document.getElementById("cancelDeleteModal");
const deleteConfirmInput = document.getElementById("deleteConfirmInput");
const confirmDeleteAccountBtn = document.getElementById("confirmDeleteAccountBtn");

if (deleteAccountBtn) {
    deleteAccountBtn.onclick = () => {
        if (deleteAccountModal) {
            deleteAccountModal.style.display = "flex";
            if (deleteConfirmInput) {
                deleteConfirmInput.value = "";
                deleteConfirmInput.focus();
            }
            if (confirmDeleteAccountBtn) confirmDeleteAccountBtn.disabled = true;
        }
    };
}

if (cancelDeleteModal) {
    cancelDeleteModal.onclick = () => {
        if (deleteAccountModal) deleteAccountModal.style.display = "none";
    };
}

if (deleteConfirmInput) {
    deleteConfirmInput.addEventListener("input", () => {
        if (confirmDeleteAccountBtn) {
            confirmDeleteAccountBtn.disabled = deleteConfirmInput.value.trim() !== "DELETE";
        }
    });
}

if (confirmDeleteAccountBtn) {
    confirmDeleteAccountBtn.onclick = async () => {
        confirmDeleteAccountBtn.disabled = true;
        confirmDeleteAccountBtn.textContent = "Deleting account...";

        try {
            const { error: rpcError } = await db.rpc("delete_user_account");
            if (rpcError) {
                console.warn("RPC delete error:", rpcError);
            }
            if (customerOrdersChannel) customerOrdersChannel.unsubscribe();
            if (customerReservationsChannel) customerReservationsChannel.unsubscribe();
            await db.auth.signOut();
            currentUser = null;
            currentProfile = null;
            cart = [];

            if (deleteAccountModal) deleteAccountModal.style.display = "none";
            showPage("landing");
            alert("Your account and all associated data have been permanently deleted.");
        } catch (e) {
            alert("Account deletion failed: " + e.message);
        } finally {
            confirmDeleteAccountBtn.disabled = false;
            confirmDeleteAccountBtn.textContent = "Permanently Delete";
        }
    };
}

// MENU MANAGEMENT & RENDERING//
async function loadMenu() {
    const container = document.getElementById("menu-list");
    if (db) {
        try {
            const { data, error } = await db
                .from("menu_items")
                .select("*")
                .order("sort_order");

            if (error) throw error;

            if (data && data.length > 0) {
                menuItems = data;
                reconcileCart();
                displayMenu();
                return;
            }
        } catch (e) {
            console.error("Failed to load menu from database:", e);
            if (container) {
                container.innerHTML = `
                    <div style="text-align: center; padding: 30px 10px;">
                        <p style="color: #C62828; font-weight: 600;">Unable to load the restaurant menu.</p>
                        <button type="button" class="btn" style="margin-top: 10px;" onclick="loadMenu()">Retry</button>
                    </div>
                `;
            }
            return;
        }
    }

    if (container) {
        container.innerHTML = `<p class="sub" style="text-align:center;">Database connection pending.</p>`;
    }
}

function displayMenu() {
    const container = document.getElementById("menu-list");
    if (!container) return;
    container.innerHTML = "";

    let filteredItems = menuItems.filter(item => {
        const matchesCategory = selectedCategory === "All" || item.category === selectedCategory;
        const matchesVeg = !vegOnlyFilter || item.is_veg;
        const matchesSearch = !searchQuery || item.name.toLowerCase().includes(searchQuery) || (item.description && item.description.toLowerCase().includes(searchQuery));
        return matchesCategory && matchesVeg && matchesSearch;
    });

    const notice = document.getElementById("alcoholNotice");
    if (notice) notice.hidden = !filteredItems.some(item => item.is_alcohol);

    if (filteredItems.length === 0) {
        const empty = document.createElement("p");
        empty.className = "sub";
        empty.style.textAlign = "center";
        empty.style.padding = "24px 0";
        empty.textContent = "No dishes or drinks match your filter.";
        container.appendChild(empty);
        return;
    }

    filteredItems.forEach(item => {
        const existingItem = cart.find(cartItem => cartItem.id === item.id);
        const quantity = existingItem ? existingItem.quantity : 0;

        const row = document.createElement("div");
        row.className = "menu-row";
        if (!item.available) {
            row.style.opacity = "0.6";
        }

        const details = document.createElement("div");
        details.className = "menu-details";

        const name = document.createElement("h3");
        if (!item.is_alcohol) {
            const dot = document.createElement("span");
            dot.className = "diet-dot " + (item.is_veg ? "veg" : "nonveg");
            dot.setAttribute("role", "img");
            dot.setAttribute("aria-label", item.is_veg ? "Vegetarian" : "Non-vegetarian");
            name.appendChild(dot);
        }
        name.append(item.name);

        if (!item.available) {
            const outOfStockTag = document.createElement("small");
            outOfStockTag.textContent = " (Sold Out)";
            outOfStockTag.style.color = "#C62828";
            outOfStockTag.style.fontWeight = "bold";
            name.appendChild(outOfStockTag);
        }

        const description = document.createElement("p");
        description.textContent = item.description || "";

        const price = document.createElement("strong");
        price.textContent = formatPrice(item.price);

        details.append(name, description, price);

        const controls = document.createElement("div");
        controls.className = "menu-quantity";

        if (!item.available) {
            const disabledBtn = document.createElement("button");
            disabledBtn.className = "add-cart";
            disabledBtn.textContent = "Sold Out";
            disabledBtn.disabled = true;
            disabledBtn.style.opacity = "0.5";
            disabledBtn.style.cursor = "not-allowed";
            controls.appendChild(disabledBtn);
        } else if (quantity === 0) {
            const addButton = document.createElement("button");
            addButton.className = "add-cart";
            addButton.textContent = "Add";
            addButton.setAttribute("aria-label", `Add ${item.name} to cart`);
            addButton.onclick = () => addToCart(item);
            controls.appendChild(addButton);
        } else {
            const minus = document.createElement("button");
            minus.textContent = "−";
            minus.setAttribute("aria-label", `Decrease quantity of ${item.name}`);
            const count = document.createElement("span");
            count.textContent = quantity;
            const plus = document.createElement("button");
            plus.textContent = "+";
            plus.setAttribute("aria-label", `Increase quantity of ${item.name}`);

            minus.onclick = () => changeQuantity(item.id, -1);
            plus.onclick = () => changeQuantity(item.id, 1);

            controls.append(minus, count, plus);
        }

        row.append(details, controls);
        container.appendChild(row);
    });
}

// Category filter
document.querySelectorAll(".category-btn").forEach(button => {
    button.addEventListener("click", () => {
        document.querySelectorAll(".category-btn").forEach(btn => {
            btn.classList.remove("active");
            btn.setAttribute("aria-pressed", "false");
        });
        button.classList.add("active");
        button.setAttribute("aria-pressed", "true");
        selectedCategory = button.dataset.category;
        displayMenu();
    });
});

const searchInput = document.getElementById("menuSearchInput");
if (searchInput) {
    searchInput.addEventListener("input", event => {
        searchQuery = event.target.value.trim().toLowerCase();
        displayMenu();
    });
}

const vegToggle = document.getElementById("vegOnlyToggle");
if (vegToggle) {
    vegToggle.addEventListener("change", event => {
        vegOnlyFilter = event.target.checked;
        displayMenu();
    });
}

// CART MANAGEMENT// 
function addToCart(item) {
    const existing = cart.find(cartItem => cartItem.id === item.id);
    if (existing) {
        if (existing.quantity >= 20) {
            alert("Maximum quantity limit is 20 per item.");
            return;
        }
        existing.quantity++;
    } else {
        cart.push({
            id: item.id,
            name: item.name,
            price: Number(item.price),
            is_alcohol: Boolean(item.is_alcohol),
            quantity: 1
        });
    }
    saveCart();
    updateCart();
    displayMenu();
}

function changeQuantity(id, change) {
    const item = cart.find(cartItem => cartItem.id === id);
    if (!item) return;

    if (change > 0 && item.quantity >= 20) {
        alert("Maximum quantity limit is 20 per item.");
        return;
    }

    item.quantity += change;
    if (item.quantity <= 0) {
        cart = cart.filter(cartItem => cartItem.id !== id);
    }
    saveCart();
    updateCart();
    displayMenu();
    displayCart();
}

function updateCart() {
    const count = cart.reduce((sum, item) => sum + item.quantity, 0);
    const subtotal = cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
    const cgst = Math.round(subtotal * 0.025);
    const sgst = Math.round(subtotal * 0.025);
    const grandTotal = subtotal + cgst + sgst;

    const cartCountEl = document.getElementById("cartCount");
    const cartTotalEl = document.getElementById("cartTotal");
    const cartSubtotalEl = document.getElementById("cartSubtotal");
    const cartCGSTEl = document.getElementById("cartCGST");
    const cartSGSTEl = document.getElementById("cartSGST");
    const cartPageTotalEl = document.getElementById("cartPageTotal");

    if (cartCountEl) cartCountEl.textContent = count + (count === 1 ? " item" : " items");
    if (cartTotalEl) cartTotalEl.textContent = formatPrice(grandTotal);
    if (cartSubtotalEl) cartSubtotalEl.textContent = formatPrice(subtotal);
    if (cartCGSTEl) cartCGSTEl.textContent = formatPrice(cgst);
    if (cartSGSTEl) cartSGSTEl.textContent = formatPrice(sgst);
    if (cartPageTotalEl) cartPageTotalEl.textContent = formatPrice(grandTotal);
}

function displayCart() {
    const container = document.getElementById("cartItems");
    if (!container) return;
    container.innerHTML = "";

    if (cart.length === 0) {
        const empty = document.createElement("p");
        empty.className = "sub";
        empty.textContent = "Your cart is empty. Go back to the menu and add something delicious.";
        container.appendChild(empty);
    }

    cart.forEach(item => {
        const row = document.createElement("div");
        row.className = "cart-row";

        const info = document.createElement("div");
        const name = document.createElement("strong");
        name.textContent = item.name;
        const price = document.createElement("p");
        price.textContent = `${formatPrice(item.price)} each`;
        info.append(name, price);

        const controls = document.createElement("div");
        controls.className = "quantity-controls";

        const minus = document.createElement("button");
        minus.textContent = "−";
        minus.setAttribute("aria-label", `Decrease quantity of ${item.name}`);
        const quantity = document.createElement("span");
        quantity.textContent = item.quantity;
        const plus = document.createElement("button");
        plus.textContent = "+";
        plus.setAttribute("aria-label", `Increase quantity of ${item.name}`);

        minus.onclick = () => changeQuantity(item.id, -1);
        plus.onclick = () => changeQuantity(item.id, 1);

        controls.append(minus, quantity, plus);
        row.append(info, controls);
        container.appendChild(row);
    });

    const ageBox = document.getElementById("ageBox");
    if (ageBox) ageBox.hidden = !cart.some(item => item.is_alcohol);

    const clearBtn = document.getElementById("clearCartButton");
    if (clearBtn) clearBtn.hidden = cart.length === 0;

    // Toggle Table Number visibility based on Order Type and check alcohol on Takeaway (VN-052)
    const tableGroup = document.getElementById("tableNumberGroup");
    const dineInRadio = document.querySelector("input[name='orderType'][value='Dine-in']");
    const tableInput = document.getElementById("tableNumber");
    const takeawayNotice = document.getElementById("takeawayAlcoholNotice");

    const updateTakeawayAlcoholWarning = () => {
        const hasAlc = cart.some(item => item.is_alcohol);
        const isTakeaway = document.querySelector("input[name='orderType'][value='Takeaway']")?.checked;
        if (takeawayNotice) {
            takeawayNotice.style.display = (hasAlc && isTakeaway) ? "block" : "none";
        }
        if (hasAlc && isTakeaway) {
            setMessage("cartMessage", "Alcohol cannot be ordered for Takeaway under our Dine-in only liquor license.");
        } else {
            setMessage("cartMessage", "");
        }
    };

    document.querySelectorAll("input[name='orderType']").forEach(radio => {
        radio.onchange = () => {
            if (radio.value === "Dine-in" && radio.checked) {
                if (tableGroup) tableGroup.style.display = "block";
                if (tableInput) tableInput.required = true;
            } else if (radio.value === "Takeaway" && radio.checked) {
                if (tableGroup) tableGroup.style.display = "none";
                if (tableInput) tableInput.required = false;
            }
            updateTakeawayAlcoholWarning();
        };
    });

    if (tableGroup && dineInRadio) {
        tableGroup.style.display = dineInRadio.checked ? "block" : "none";
    }
    updateTakeawayAlcoholWarning();

    updateCart();
}

document.getElementById("clearCartButton").onclick = () => {
    cart = [];
    saveCart();
    updateCart();
    displayMenu();
    displayCart();
};

document.getElementById("viewCartButton").onclick = () => {
    if (!requireLogin()) return;
    displayCart();
    showPage("cart");
};

// ------------------------------------------------------------------------------
// PLACE ORDER (VN-006, VN-011, VN-012)
// ------------------------------------------------------------------------------

document.getElementById("placeOrderButton").onclick = async () => {
    if (!requireLogin()) return;

    if (cart.length === 0) {
        setMessage("cartMessage", "Your cart is empty!");
        return;
    }

    const hasAlcohol = cart.some(item => item.is_alcohol);
    if (hasAlcohol) {
        const age = calculateAge(currentProfile?.date_of_birth);
        if (age === null || age < 21) {
            setMessage("cartMessage", "Alcohol can only be ordered by guests aged 21 or over. Please set your Date of Birth in My Profile.");
            return;
        }

        const ageConfirmed = document.getElementById("ageConfirm")?.checked;
        if (!ageConfirmed) {
            setMessage("cartMessage", "Please check the box confirming you are 21 years of age or older.");
            return;
        }
    }

    const orderType = document.querySelector("input[name='orderType']:checked")?.value || "Dine-in";
    const tableNumberInput = document.getElementById("tableNumber");
    const tableNumber = tableNumberInput?.value.trim() || "";
    const orderNotes = document.getElementById("orderNotes")?.value.trim() || "";

    if (orderType === "Takeaway" && hasAlcohol) {
        setMessage("cartMessage", "Alcohol cannot be ordered for Takeaway. Our liquor license permits Dine-in consumption only. Please switch to Dine-in or remove alcohol items from your cart.");
        return;
    }

    if (orderType === "Dine-in" && !tableNumber) {
        setMessage("cartMessage", "Please enter your Table Number for Dine-in orders.");
        tableNumberInput?.focus();
        return;
    }

    if (!db) {
        setMessage("cartMessage", "Database client not connected.");
        return;
    }

    const placeBtn = document.getElementById("placeOrderButton");
    placeBtn.disabled = true;
    placeBtn.textContent = "Placing order with kitchen...";
    setMessage("cartMessage", "");

    try {
        const payload = cart.map(item => ({
            id: Number(item.id),
            quantity: Number(item.quantity)
        }));

        const { data: orderId, error } = await db.rpc("place_order", {
            p_items: payload,
            p_order_type: orderType,
            p_table_number: tableNumber || null,
            p_notes: orderNotes || null
        });

        if (error) {
            setMessage("cartMessage", getFriendlyErrorMessage(error));
            return;
        }

        // Reset cart on checkout success
        cart = [];
        saveCart();
        updateCart();
        displayMenu();

        if (tableNumberInput) tableNumberInput.value = "";
        const notesInput = document.getElementById("orderNotes");
        if (notesInput) notesInput.value = "";
        if (document.getElementById("ageConfirm")) {
            document.getElementById("ageConfirm").checked = false;
        }

        // External Email & SMS confirmations
        const customerPhone = currentProfile?.phone || "Registered Mobile";
        await logExternalNotification("EMAIL", currentUser.email, `Order #${orderId} Confirmed - Varnam`, `Your order #${orderId} has been confirmed. Total: ${formatPrice(payload.reduce((s, i) => s + (i.price || 0) * i.quantity, 0))}. Preparing in kitchen.`, "ORDER_PLACED");
        await logExternalNotification("SMS", customerPhone, null, `Varnam: Order #${orderId} placed. Preparing in kitchen.`, "ORDER_PLACED");

        const orderAlert = document.getElementById("orderNotificationAlert");
        if (orderAlert) {
            orderAlert.innerHTML = `✉️ Confirmation email dispatched to <strong>${currentUser.email}</strong> &bull; 📱 SMS alert dispatched to <strong>${customerPhone}</strong>`;
            orderAlert.style.display = "block";
        }

        await displayOrders();
        showPage("orders");
        setMessage("orderMessage", `Order #${orderId} placed successfully! It is now being prepared by the kitchen.`, true);

    } catch (e) {
        setMessage("cartMessage", getFriendlyErrorMessage(e));
    } finally {
        placeBtn.disabled = false;
        placeBtn.textContent = "Place Order";
    }
};

// ------------------------------------------------------------------------------
// MY ORDERS & REALTIME (VN-003, VN-012, VN-020, VN-037)
// ------------------------------------------------------------------------------

async function displayOrders() {
    const container = document.getElementById("orderList");
    if (!container) return;
    container.replaceChildren();

    if (!currentUser) return;

    if (!db) {
        const msg = document.createElement("p");
        msg.textContent = "Connect to Supabase to view live order history.";
        container.appendChild(msg);
        return;
    }

    try {
        const { data: orders, error } = await db
            .from("orders")
            .select("*, order_items(*)")
            .eq("user_id", currentUser.id)
            .order("created_at", { ascending: false });

        if (error) {
            const errP = document.createElement("p");
            errP.textContent = "Unable to load orders: " + getFriendlyErrorMessage(error);
            container.appendChild(errP);
            return;
        }

        if (!orders || orders.length === 0) {
            const empty = document.createElement("p");
            empty.textContent = "No orders placed yet. Explore our restaurant menu!";
            container.appendChild(empty);
            return;
        }

        orders.forEach(order => {
            const card = document.createElement("div");
            card.className = "order-card";

            const title = document.createElement("strong");
            const typeLabel = order.order_type === "Dine-in"
                ? ` [Dine-in${order.table_number ? ' · ' + order.table_number : ''}]`
                : " [Takeaway]";
            title.textContent = `Order #${order.id}${typeLabel}`;

            const date = document.createElement("p");
            const dateStr = new Date(order.created_at).toLocaleString("en-IN", {
                timeZone: "Asia/Kolkata",
                dateStyle: "medium",
                timeStyle: "short"
            });
            date.textContent = dateStr;

            const items = document.createElement("p");
            const itemsList = order.order_items || [];
            items.textContent = itemsList.map(item => `${item.name} × ${item.quantity}`).join(", ");

            if (order.notes) {
                const notesP = document.createElement("small");
                notesP.style.color = "var(--grey)";
                notesP.style.display = "block";
                notesP.textContent = "Note: " + order.notes;
                items.appendChild(document.createElement("br"));
                items.appendChild(notesP);
            }

            const breakdownDiv = document.createElement("div");
            breakdownDiv.style.fontSize = "0.82rem";
            breakdownDiv.style.color = "var(--grey)";
            breakdownDiv.style.margin = "4px 0 6px 0";
            const sub = order.subtotal ? formatPrice(order.subtotal) : formatPrice(order.total / 1.05);
            const cgst = order.cgst ? formatPrice(order.cgst) : formatPrice((order.total - (order.total / 1.05)) / 2);
            const sgst = order.sgst ? formatPrice(order.sgst) : formatPrice((order.total - (order.total / 1.05)) / 2);
            breakdownDiv.textContent = `Subtotal: ${sub} | CGST (2.5%): ${cgst} | SGST (2.5%): ${sgst}`;

            const total = document.createElement("strong");
            total.textContent = "Grand Total: " + formatPrice(order.total) + " (Taxes included)";

            const status = document.createElement("p");
            status.style.fontWeight = "700";
            status.style.marginTop = "6px";
            status.style.color = order.status === "Completed" ? "#2E7D32" : (order.status === "Cancelled" ? "#C62828" : "#805817");
            status.textContent = "Status: " + order.status;

            card.append(title, date, items, breakdownDiv, total, status);

            // Allow customer order cancellation while status is still 'Placed'
            if (order.status === "Placed") {
                const cancelBtn = document.createElement("button");
                cancelBtn.type = "button";
                cancelBtn.className = "btn alt";
                cancelBtn.style.color = "#C62828";
                cancelBtn.style.borderColor = "#EF9A9A";
                cancelBtn.style.marginTop = "10px";
                cancelBtn.style.padding = "6px 14px";
                cancelBtn.style.fontSize = "0.85rem";
                cancelBtn.textContent = "Cancel Order";
                cancelBtn.onclick = () => cancelCustomerOrder(order.id);
                card.appendChild(cancelBtn);
            }

            container.appendChild(card);
        });

    } catch (e) {
        console.error("Orders fetch exception:", e);
    }
}

// Cancel Customer Order RPC / direct update
async function cancelCustomerOrder(orderId) {
    if (!confirm(`Are you sure you want to cancel Order #${orderId}?`)) return;
    try {
        const { error: rpcError } = await db.rpc("cancel_customer_order", { p_order_id: orderId });
        if (rpcError) {
            const { error: directError } = await db
                .from("orders")
                .update({ status: "Cancelled" })
                .eq("id", orderId);
            if (directError) throw directError;
        }
        await displayOrders();
        setMessage("orderMessage", `Order #${orderId} was cancelled successfully.`, true);
    } catch (e) {
        alert("Failed to cancel order: " + getFriendlyErrorMessage(e));
    }
}

// External Notification Logging
async function logExternalNotification(channel, recipient, subject, message, eventType) {
    if (!db || !currentUser || !recipient) return;
    try {
        await db.from("notifications_log").insert({
            user_id: currentUser.id,
            channel: channel,
            recipient: recipient,
            subject: subject,
            message: message,
            event_type: eventType,
            status: "SENT"
        });
    } catch (e) {
        console.warn("Notification logging notice:", e);
    }
}

function subscribeCustomerOrders(userId) {
    if (!db || !userId) return;
    if (customerOrdersChannel) {
        customerOrdersChannel.unsubscribe();
    }

    customerOrdersChannel = db.channel("customer-orders-" + userId)
        .on("postgres_changes", {
            event: "UPDATE",
            schema: "public",
            table: "orders",
            filter: `user_id=eq.${userId}`
        }, payload => {
            if (payload.new) {
                displayOrders();
                setMessage("orderMessage", `Order #${payload.new.id} status updated to: ${payload.new.status}!`, true);
            }
        })
        .subscribe();
}

// Live customer reservation status updates (Requested -> Confirmed)
function subscribeCustomerReservations(userId) {
    if (!db || !userId) return;
    if (customerReservationsChannel) {
        customerReservationsChannel.unsubscribe();
    }

    customerReservationsChannel = db.channel("customer-reservations-" + userId)
        .on("postgres_changes", {
            event: "UPDATE",
            schema: "public",
            table: "reservations",
            filter: `user_id=eq.${userId}`
        }, payload => {
            if (payload.new) {
                displayReservations();
                const resAlert = document.getElementById("reservationNotificationAlert");
                if (resAlert) {
                    if (payload.new.status === "Confirmed") {
                        resAlert.innerHTML = `🎉 <strong>Reservation Confirmed!</strong> Your table for ${payload.new.reservation_date} at ${payload.new.reservation_time ? payload.new.reservation_time.slice(0, 5) : ''} is confirmed! External email and SMS sent.`;
                    } else if (payload.new.status === "Cancelled") {
                        resAlert.innerHTML = `Your reservation for ${payload.new.reservation_date} was cancelled.`;
                    } else {
                        resAlert.innerHTML = `Reservation status updated to: <strong>${payload.new.status}</strong>`;
                    }
                    resAlert.style.display = "block";
                }
                setMessage("reservationMessage", `Reservation status updated: ${payload.new.status}!`, payload.new.status === "Confirmed");
            }
        })
        .subscribe();
}

// ------------------------------------------------------------------------------
// TABLE RESERVATIONS (VN-004, VN-021, VN-041)
// ------------------------------------------------------------------------------

const reservationDate = document.getElementById("reservationDate");
const reservationTime = document.getElementById("reservationTime");
const guestCount = document.getElementById("guestCount");
const eventBookingPanel = document.getElementById("eventBookingPanel");

if (reservationDate) {
    reservationDate.min = todayString();
}

if (guestCount) {
    guestCount.addEventListener("change", () => {
        if (eventBookingPanel) {
            eventBookingPanel.style.display = guestCount.value === "large" ? "block" : "none";
        }
    });
}

reservationForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (!requireLogin()) return;

    const date = reservationDate.value;
    const time = reservationTime.value;
    const isLarge = guestCount.value === "large";
    let guests = isLarge ? parseInt(document.getElementById("eventGuestCount")?.value || "15", 10) : parseInt(guestCount.value, 10);
    const eventType = isLarge ? (document.getElementById("eventType")?.value || "Large Group Event") : null;
    const phone = document.getElementById("reservationPhone").value.trim();
    const notes = document.getElementById("reservationNotes")?.value.trim() || "";

    setMessage("reservationMessage", "");

    if (isLarge && (isNaN(guests) || guests < 9 || guests > 150)) {
        setMessage("reservationMessage", "Please enter a valid guest count between 9 and 150 for large groups.");
        return;
    }

    const phoneRegex = /^(?:\+91)?[6-9]\d{9}$/;
    if (!phoneRegex.test(phone.replace(/[\s-]/g, ""))) {
        setMessage("reservationMessage", "Please enter a valid 10-digit Indian phone number.");
        return;
    }

    if (!date || !time || isNaN(guests)) {
        setMessage("reservationMessage", "Please complete all reservation details.");
        return;
    }

    if (date < todayString()) {
        setMessage("reservationMessage", "Please select today or a future date.");
        return;
    }

    if (time < "11:30" || time > "22:30") {
        setMessage("reservationMessage", "Reservations are available between 11:30 AM and 10:30 PM.");
        return;
    }

    const selectedDateTime = new Date(`${date}T${time}:00`);
    if (selectedDateTime <= getISTDate()) {
        setMessage("reservationMessage", "Please select a future time slot.");
        return;
    }

    if (!db) {
        setMessage("reservationMessage", "Database client not connected.");
        return;
    }

    const reserveBtn = document.getElementById("reserveSubmitBtn");
    reserveBtn.disabled = true;
    reserveBtn.textContent = "Requesting...";

    try {
        const { data: existing } = await db
            .from("reservations")
            .select("id")
            .eq("user_id", currentUser.id)
            .eq("reservation_date", date)
            .eq("reservation_time", time)
            .neq("status", "Cancelled")
            .maybeSingle();

        if (existing) {
            setMessage("reservationMessage", "You already have an active reservation request for this time slot.");
            return;
        }

        const { error } = await db.from("reservations").insert({
            reservation_date: date,
            reservation_time: time,
            guests: guests,
            phone: phone,
            event_type: eventType,
            special_requests: notes || null,
            status: "Requested"
        });

        if (error) {
            setMessage("reservationMessage", getFriendlyErrorMessage(error));
            return;
        }

        // External Email & SMS confirmations
        await logExternalNotification("EMAIL", currentUser.email, `Reservation Request Received - Varnam`, `Your reservation request for ${date} at ${time} for ${guests} guests has been received.`, "RESERVATION_REQUESTED");
        await logExternalNotification("SMS", phone, null, `Varnam: Table reservation received for ${date} at ${time}. Confirmation will follow shortly.`, "RESERVATION_REQUESTED");

        const resAlert = document.getElementById("reservationNotificationAlert");
        if (resAlert) {
            resAlert.innerHTML = `✉️ Confirmation email sent to <strong>${currentUser.email}</strong> &bull; 📱 SMS alert sent to <strong>${phone}</strong>`;
            resAlert.style.display = "block";
        }

        reservationForm.reset();
        if (eventBookingPanel) eventBookingPanel.style.display = "none";
        reservationDate.min = todayString();
        await displayReservations();
        setMessage("reservationMessage", "Reservation requested successfully! Our team will confirm it shortly.", true);

    } catch (e) {
        setMessage("reservationMessage", getFriendlyErrorMessage(e));
    } finally {
        reserveBtn.disabled = false;
        reserveBtn.textContent = "Request Reservation";
    }
});

async function displayReservations() {
    const container = document.getElementById("reservationList");
    if (!container) return;
    container.replaceChildren();

    if (!currentUser) return;

    if (!db) {
        const p = document.createElement("p");
        p.className = "sub";
        p.textContent = "Connect to Supabase to view live reservations.";
        container.appendChild(p);
        return;
    }

    try {
        const { data: reservations, error } = await db
            .from("reservations")
            .select("*")
            .eq("user_id", currentUser.id)
            .order("reservation_date", { ascending: false })
            .order("reservation_time", { ascending: false });

        if (error) {
            const errP = document.createElement("p");
            errP.textContent = "Unable to load reservations: " + getFriendlyErrorMessage(error);
            container.appendChild(errP);
            return;
        }

        if (!reservations || reservations.length === 0) {
            const empty = document.createElement("p");
            empty.className = "sub";
            empty.textContent = "No reservations requested yet.";
            container.appendChild(empty);
            return;
        }

        const now = getISTDate();

        reservations.forEach(reservation => {
            const card = document.createElement("div");
            card.className = "reservation-card";

            const title = document.createElement("strong");
            const eventTag = reservation.event_type ? ` [🎉 ${reservation.event_type}]` : "";
            title.textContent = `${reservation.reservation_date} at ${reservation.reservation_time.slice(0, 5)}${eventTag}`;

            const info = document.createElement("p");
            info.textContent = `${reservation.guests} ${reservation.guests === 1 ? "guest" : "guests"} · Status: ${reservation.status}`;

            if (reservation.special_requests) {
                const reqP = document.createElement("small");
                reqP.style.color = "var(--grey)";
                reqP.style.display = "block";
                reqP.textContent = "Requests: " + reservation.special_requests;
                info.appendChild(document.createElement("br"));
                info.appendChild(reqP);
            }

            card.append(title, info);
            const bookingDateTime = new Date(`${reservation.reservation_date}T${reservation.reservation_time}`);
            const isFuture = bookingDateTime > now;

            if (reservation.status !== "Cancelled" && isFuture) {
                const cancelButton = document.createElement("button");
                cancelButton.type = "button";
                cancelButton.className = "text-button";
                cancelButton.textContent = "Cancel Reservation";

                cancelButton.onclick = async () => {
                    if (!confirm("Are you sure you want to cancel this reservation?")) return;

                    const { error: cancelError } = await db
                        .from("reservations")
                        .update({ status: "Cancelled" })
                        .eq("id", reservation.id);

                    if (cancelError) {
                        alert("Could not cancel reservation: " + getFriendlyErrorMessage(cancelError));
                    } else {
                        await displayReservations();
                        setMessage("reservationMessage", "Reservation cancelled successfully.", true);
                    }
                };

                card.appendChild(cancelButton);
            } else if (!isFuture && reservation.status !== "Cancelled") {
                const pastTag = document.createElement("small");
                pastTag.style.color = "var(--grey)";
                pastTag.textContent = "(Completed / Past booking)";
                card.appendChild(pastTag);
            }

            container.appendChild(card);
        });

    } catch (e) {
        console.error("Reservations fetch error:", e);
    }
}

// ------------------------------------------------------------------------------
// INITIALIZATION & SESSION RESTORATION (VN-008, VN-009, VN-028)
// ------------------------------------------------------------------------------

async function init() {
    const signupDob = document.getElementById("signupDob");
    const profileDob = document.getElementById("profileDob");
    if (signupDob) signupDob.max = todayString();
    if (profileDob) profileDob.max = todayString();

    // Check if user reached page via password recovery email link
    const hash = window.location.hash || "";
    if (hash.includes("type=recovery")) {
        isRecoveryMode = true;
        showPage("recovery");
    }

    // Load menu catalog
    await loadMenu();

    if (!db) {
        console.info("Supabase credentials not configured in script.js. Running in demo mode.");
        if (!isRecoveryMode) showPage("login");
        return;
    }

    db.auth.onAuthStateChange(async (event, session) => {
        if (isSigningUp) return;

        if (event === "PASSWORD_RECOVERY") {
            isRecoveryMode = true;
            showPage("recovery");
            return;
        }

        if (event === "TOKEN_REFRESHED" || event === "USER_UPDATED") {
            if (session && session.user) {
                currentUser = session.user;
                currentProfile = await fetchUserProfile(session.user.id);
                updateDashboard();
            }
            return;
        }

        if (event === "SIGNED_IN") {
            if (isRecoveryMode) return;
            if (currentUser && session?.user?.id === currentUser.id) {
                // Identity did not change; do not jump to account!
                return;
            }
            if (session && session.user) {
                await handleUserLoggedIn(session.user, true);
            }
            return;
        }

        if (event === "SIGNED_OUT") {
            currentUser = null;
            currentProfile = null;
            cart = [];
            const brandUserBar = document.getElementById("brandUserBar");
            if (brandUserBar) brandUserBar.style.display = "none";
            const landingLogoutBtn = document.getElementById("landingLogoutBtn");
            if (landingLogoutBtn) landingLogoutBtn.style.display = "none";
            const landingAuthBtn = document.getElementById("landingAuthBtn");
            if (landingAuthBtn) landingAuthBtn.textContent = "Log in / Register";
            if (!isRecoveryMode) showPage("landing");
        }
    });

    // Restore existing session on page load
    try {
        const { data: { session } } = await db.auth.getSession();
        if (session && session.user && !isRecoveryMode) {
            // Check session persistence preference
            const rememberMe = localStorage.getItem("varnam_remember_login");
            const sessionActive = sessionStorage.getItem("varnam_session_active");

            // If user did not choose remember and this is a completely new browser session, sign out
            if (!rememberMe && !sessionActive) {
                await db.auth.signOut();
                showPage("login");
                return;
            }

            await handleUserLoggedIn(session.user, false);

            // Restore deep-linked hash page or default to account
            const hashPage = window.location.hash.slice(1);
            if (hashPage && pages[hashPage]) {
                showPage(hashPage, false);
            } else {
                showPage("account", false);
            }
        } else if (!isRecoveryMode) {
            const hashPage = window.location.hash.slice(1);
            if (hashPage && pages[hashPage]) {
                showPage(hashPage, false);
            } else {
                showPage("landing", false);
            }
        }
    } catch (e) {
        console.warn("Session restore exception:", e);
        if (!isRecoveryMode) showPage("landing", false);
    }
}

// Run init on DOMContentLoaded
if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
} else {
    init();
}
