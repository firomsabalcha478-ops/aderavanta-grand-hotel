const reviewList = document.getElementById('reviewList');
const reviewSummary = document.getElementById('reviewsSummary');
const reviewForm = document.getElementById('reviewForm');
const reviewAccessNotice = document.getElementById('reviewAccessNotice');
const reviewLoginPrompt = document.getElementById('reviewLoginPrompt');
const reviewNotice = document.getElementById('reviewNotice');
const customerReviewList = document.getElementById('customerReviewList');
const reviewBooking = document.getElementById('reviewBooking');
const reviewSubmitButton = document.getElementById('reviewSubmitButton');

function makeReviewElement(tag, className, value) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (value !== undefined) element.textContent = value;
    return element;
}

async function requestReviewApi(url, options) {
    const response = await fetch(url, {
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        ...options
    });
    const text = await response.text();
    let result;
    try {
        result = text ? JSON.parse(text) : {};
    } catch (error) {
        throw new Error('The server returned an invalid response.');
    }
    if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
    return result;
}

function formattedReviewDate(value) {
    if (typeof value !== 'string') return '';
    const isoValue = value.includes(' ')
        ? `${value.replace(' ', 'T')}Z`
        : `${value}T00:00:00Z`;
    const date = new Date(isoValue);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString();
}

function appendReviewStars(card, rating) {
    const stars = makeReviewElement(
        'p',
        'review-stars',
        `${'★'.repeat(rating)}${'☆'.repeat(5 - rating)}`
    );
    stars.setAttribute('aria-label', `${rating} out of 5 stars`);
    card.appendChild(stars);
}

function renderPublicReview(review) {
    const card = makeReviewElement('article', 'review-card');
    card.appendChild(makeReviewElement('h3', '', review.guestName));
    appendReviewStars(card, review.rating);
    card.appendChild(makeReviewElement('p', '', review.reviewText));
    const ratings = [
        ['Room cleanliness', review.cleanlinessRating],
        ['Staff service', review.serviceRating],
        ['Food quality', review.foodRating]
    ].filter(([, rating]) => Number.isInteger(rating));
    if (ratings.length) {
        card.appendChild(makeReviewElement(
            'p',
            'review-rating-breakdown',
            ratings.map(([label, rating]) => `${label}: ${rating}/5`).join(' · ')
        ));
    }
    if (review.verifiedStay) {
        card.appendChild(makeReviewElement('p', 'review-verified', 'Verified stay'));
    }
    const dateText = formattedReviewDate(review.createdAt);
    if (dateText) {
        const date = makeReviewElement('time', 'review-date', dateText);
        date.dateTime = review.createdAt;
        card.appendChild(date);
    }
    if (review.adminResponse) {
        card.appendChild(makeReviewElement('p', 'review-response', `Hotel response: ${review.adminResponse}`));
    }
    return card;
}

async function loadPublicReviews() {
    try {
        const result = await requestReviewApi('/api/reviews', { cache: 'no-store' });
        if (!Number.isSafeInteger(result.reviewCount) || !Array.isArray(result.reviews)) {
            throw new Error('Guest review response was invalid.');
        }
        reviewSummary.textContent = result.reviewCount
            ? `${Number(result.averageRating).toFixed(1)} / 5 · ${result.reviewCount} published ${result.reviewCount === 1 ? 'review' : 'reviews'}`
            : 'No published guest reviews yet.';
        reviewList.replaceChildren();
        if (!result.reviews.length) {
            reviewList.appendChild(makeReviewElement(
                'p',
                'review-empty',
                'Be one of the first guests to share a verified stay experience.'
            ));
            return;
        }
        result.reviews.forEach(review => reviewList.appendChild(renderPublicReview(review)));
    } catch (error) {
        console.error('Unable to load guest reviews:', error);
        reviewSummary.textContent = error.message || 'Guest reviews could not be loaded.';
        reviewList.replaceChildren();
    }
}

function renderCustomerReview(review) {
    const card = makeReviewElement('article', 'review-card');
    card.appendChild(makeReviewElement('h3', '', `${review.rating}/5 · ${review.status}`));
    card.appendChild(makeReviewElement('p', '', review.reviewText));
    const details = [
        ['Room cleanliness', review.cleanlinessRating],
        ['Staff service', review.serviceRating],
        ['Food quality', review.foodRating]
    ].filter(([, rating]) => Number.isInteger(rating));
    card.appendChild(makeReviewElement(
        'p',
        'review-rating-breakdown',
        details.map(([label, rating]) => `${label}: ${rating}/5`).join(' · ')
    ));
    const dateText = formattedReviewDate(review.createdAt);
    if (dateText) card.appendChild(makeReviewElement('time', 'review-date', dateText));
    if (review.adminResponse) {
        card.appendChild(makeReviewElement('p', 'review-response', `Hotel response: ${review.adminResponse}`));
    }
    return card;
}

async function loadCustomerReviews() {
    const session = await requestReviewApi('/api/customer/session');
    if (!session.authenticated) {
        reviewAccessNotice.textContent = 'Sign in and select a completed stay linked to your account to submit a review.';
        reviewLoginPrompt.hidden = false;
        reviewForm.hidden = true;
        customerReviewList.replaceChildren(makeReviewElement(
            'p',
            'review-empty',
            'Sign in to see your submitted reviews.'
        ));
        return;
    }

    reviewLoginPrompt.hidden = true;
    const [eligibleBookings, submittedReviews] = await Promise.all([
        requestReviewApi('/api/customer/reviews/eligible-bookings'),
        requestReviewApi('/api/customer/reviews')
    ]);
    reviewBooking.replaceChildren(new Option('Choose a stay', ''));
    eligibleBookings.forEach(booking => {
        const checkout = formattedReviewDate(booking.checkOut);
        const option = new Option(
            `${booking.bookingReference} · ${booking.roomType} · checked out ${checkout}`,
            String(booking.id)
        );
        reviewBooking.appendChild(option);
    });
    reviewForm.hidden = eligibleBookings.length === 0;
    reviewAccessNotice.textContent = eligibleBookings.length
        ? `Signed in as ${session.customer.fullName}. Choose a completed stay to continue.`
        : 'No eligible completed stays are available for review. A stay can only be reviewed once.';

    customerReviewList.replaceChildren();
    if (!submittedReviews.length) {
        customerReviewList.appendChild(makeReviewElement(
            'p',
            'review-empty',
            'You have not submitted any reviews yet.'
        ));
    } else {
        submittedReviews.forEach(review => customerReviewList.appendChild(renderCustomerReview(review)));
    }
}

reviewForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!reviewForm.reportValidity()) return;
    const values = new FormData(reviewForm);
    reviewSubmitButton.disabled = true;
    reviewNotice.className = 'review-notice';
    reviewNotice.textContent = 'Submitting your review for moderation…';
    try {
        const result = await requestReviewApi('/api/customer/reviews', {
            method: 'POST',
            body: JSON.stringify({
                bookingId: Number(values.get('bookingId')),
                rating: Number(values.get('rating')),
                cleanlinessRating: Number(values.get('cleanlinessRating')),
                serviceRating: Number(values.get('serviceRating')),
                foodRating: Number(values.get('foodRating')),
                reviewText: String(values.get('reviewText')).trim()
            })
        });
        if (result.status !== 'pending') throw new Error('Review moderation status was invalid.');
        reviewForm.reset();
        reviewNotice.textContent = 'Thank you. Your feedback is saved and awaiting hotel moderation.';
        reviewNotice.classList.add('is-success');
        await loadCustomerReviews();
    } catch (error) {
        console.error('Unable to submit guest review:', error);
        reviewNotice.textContent = error.message || 'Unable to submit your review.';
        reviewNotice.classList.add('is-error');
    } finally {
        reviewSubmitButton.disabled = false;
    }
});

Promise.all([loadPublicReviews(), loadCustomerReviews()]).catch(error => {
    console.error('Unable to load customer review access:', error);
    reviewAccessNotice.textContent = error.message || 'Unable to load review access.';
});
