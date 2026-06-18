import { v2 as cloudinary } from "cloudinary";

const getCloudinaryConfigError = () => {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;

  if (!cloudName || !apiKey || !apiSecret) {
    return "Cloudinary configuration is incomplete";
  }

  cloudinary.config({
    cloud_name: cloudName,
    api_key: apiKey,
    api_secret: apiSecret,
  });

  return null;
};

const uploadBufferToCloudinary = async (file, folder) => {
  const configError = getCloudinaryConfigError();
  if (configError) {
    throw new Error(configError);
  }

  const base64 = `data:${file.mimetype};base64,${file.buffer.toString("base64")}`;

  return cloudinary.uploader.upload(base64, {
    folder,
    resource_type: "auto",
  });
};

export { uploadBufferToCloudinary };
