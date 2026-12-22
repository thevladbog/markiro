/** English V4 copy; the application interface remains Russian. */
export const PRODUCT_FACTS_EN = {
  name: "Markiro Autonom",
  heading: "Product marking on the production line",
  description:
    "Run shifts on a PC, a handheld or both. Check Data Matrix codes, aggregate cases and pallets, print SSCC labels and send reports to Chestny ZNAK.",
  handheld: {
    heading: "Packing and aggregation on a handheld",
    description:
      "Check codes, build cases and pallets, and print labels — the same operations as the station.",
    connection: "Android 9+. Connects to the main PC over your local network.",
  },
  office: "Office on PC: shifts, products and production results.",
  station: "Station: code checks, case and pallet aggregation, and SSCC label printing.",
  seats: "One workstation means one station or one handheld. Office users are counted separately.",
  softwareDescription:
    "Run production shifts using a Windows PC, an Android handheld or both. Manage output and Chestny ZNAK documents in the office. Try all features for 14 days.",
} as const;

export const V4_HOME_FAQ_EN = [
  {
    id: "trial-help",
    question: "Will it suit my production site?",
    answer:
      "Markiro is designed for small and medium manufacturers that pack products by hand. Before you start, we will check your product category and workflow with you.",
  },
  {
    id: "equipment",
    question: "Do I need a separate server?",
    answer:
      "The main PC, office and station can run on one Windows 10/11 x64 computer. Additional stations and handhelds connect over the local network. The main PC must stay on while they are in use.",
  },
  {
    id: "offline",
    question: "What works offline?",
    answer:
      "The station checks codes and packs cases and pallets without internet. Handhelds and additional stations use the local network to reach the main PC. If that link fails, work is limited to loaded data and available SSCCs. Chestny ZNAK requires internet access.",
  },
  {
    id: "faq-unf",
    question: "How do I transfer data to GIS MT and 1C?",
    answer:
      "For supported product categories, connect to Chestny ZNAK to send documents directly. For 1C:UNF, export a CSV after the shift and test the import in your configuration. There is no direct connection to 1C.",
  },
  {
    id: "expiry",
    question: "What happens when the licence expires?",
    answer:
      "An open shift can finish, and data and exports remain available. Load a new licence file to open new shifts.",
  },
  {
    id: "language",
    question: "Is the application available in English?",
    answer:
      "The application interface and printed documents are in Russian. This page describes the product for manufacturing sites in Russia; the download and pricing pages are also in Russian.",
  },
] as const;
