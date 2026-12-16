import mongoose, { Schema, Document } from "mongoose";

export interface ITestimonialImage {
  url: string;
  alt: string;
}

export interface ITestimonial extends Document {
  name:      string;
  role:      string;
  message:   string;
  rating:    number;
  avatarUrl: string;
  images:    ITestimonialImage[];
  location:  string;
  isActive:  boolean;
  sortOrder: number;
  // Only on testimonials made from a customer review (admin → Reviews → Approve). Manual ones have none
  // of these, so their JSON is exactly as before. `review` and `orderNumber` are hidden from the public list.
  verified?:    boolean;
  review?:      mongoose.Types.ObjectId;
  orderNumber?: string;
}

const TestimonialImageSchema = new Schema<ITestimonialImage>(
  {
    url: { type: String, required: true },
    alt: { type: String, default: "" },
  },
  { _id: false }
);

const TestimonialSchema = new Schema<ITestimonial>(
  {
    name:      { type: String, required: true },
    role:      { type: String, default: "" },
    // Manual testimonials are still cut at 220 by the route; a review's own text can be up to 500.
    message:   { type: String, required: true, maxlength: 500 },
    rating:    { type: Number, default: 5, min: 1, max: 5 },
    avatarUrl: { type: String, default: "" },
    images:    { type: [TestimonialImageSchema], default: [] },
    location:  { type: String, default: "" },
    isActive:  { type: Boolean, default: true },
    sortOrder: { type: Number, default: 0 },
    verified:    { type: Boolean },
    review:      { type: Schema.Types.ObjectId, ref: "Review", select: false },
    orderNumber: { type: String, select: false },
  },
  { timestamps: true }
);

export const Testimonial =
  mongoose.models.Testimonial ||
  mongoose.model<ITestimonial>("Testimonial", TestimonialSchema);
