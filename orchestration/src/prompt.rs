//! What an agent reads: the text of the task, and its images. A marker such
//! as `[Image #2]` in the text is the place where the person pasted one.
use anyhow::{bail, Context, Result};
use base64::prelude::{Engine, BASE64_STANDARD};
use canopy_scheduler::Image;
use serde_json::{json, Value};
use std::{ops::Range, path::Path};

pub(crate) struct Prompt<'a> {
    /// The words of the person. Only a marker in here is a place.
    pub instruction: &'a str,
    /// What Canopy adds after them, such as the results of earlier tasks.
    pub results: &'a str,
    pub images: &'a [Image],
}

fn markers(text: &str) -> Vec<(Range<usize>, u32)> {
    const START: &str = "[Image #";
    text.match_indices(START)
        .filter_map(|(at, _)| {
            let number = &text[at + START.len()..];
            let end = number.find(']')?;
            let range = at..at + START.len() + end + 1;
            Some((range, number[..end].parse().ok()?))
        })
        .collect()
}

fn lost(image: &Image) -> String {
    format!("An image of this task cannot be read: {}", image.path)
}

fn block(image: &Image) -> Result<Value> {
    let data = std::fs::read(&image.path).with_context(|| lost(image))?;
    let kind = match Path::new(&image.path).extension().and_then(|e| e.to_str()) {
        Some("jpg") => "jpeg",
        Some(other) => other,
        None => bail!("Unknown image type: {}", image.path),
    };
    Ok(json!({"type": "image", "source": {
        "type": "base64",
        "media_type": format!("image/{kind}"),
        "data": BASE64_STANDARD.encode(data),
    }}))
}

impl Prompt<'_> {
    /// Codex gets the images as arguments. It names them `[Image #1]`,
    /// `[Image #2]` in that order, so the markers get the same numbers. They
    /// differ after the person removed an image.
    pub fn codex(&self) -> Result<String> {
        for image in self.images {
            std::fs::File::open(&image.path).with_context(|| lost(image))?;
        }
        let mut text = String::new();
        let mut end = 0;
        for (range, number) in markers(self.instruction) {
            let place = self.images.iter().position(|i| i.number == number);
            if let Some(place) = place {
                text += &self.instruction[end..range.start];
                text += &format!("[Image #{}]", place + 1);
                end = range.end;
            }
        }
        Ok(text + &self.instruction[end..] + self.results)
    }

    /// One message for Claude Code. Each image comes after its marker, and
    /// then the whole prompt names the markers. Claude Code reads `/skill`
    /// and `@file` only in the last text, so nothing may split the prompt.
    pub fn claude(&self) -> Result<String> {
        let text = |text: String| json!({"type": "text", "text": text});
        let mut content = Vec::new();
        for image in self.images {
            content.push(text(format!("[Image #{}]:", image.number)));
            content.push(block(image)?);
        }
        content.push(text(format!("{}{}", self.instruction, self.results)));
        let message = json!({"type": "user", "message": {"role": "user", "content": content}});
        Ok(format!("{message}\n"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Images 2 and 3, as after the person removed the first one.
    fn images(name: &str) -> (std::path::PathBuf, Vec<Image>) {
        let dir = std::env::temp_dir().join(format!("canopy-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let images = [2, 3].map(|number| {
            let path = dir.join(format!("{number}.png"));
            std::fs::write(&path, number.to_string()).unwrap();
            let path = path.to_str().unwrap().to_owned();
            Image { number, path }
        });
        (dir, images.into())
    }

    /// The content of the message, with an image as the bytes of its file.
    fn claude(prompt: &Prompt) -> Vec<String> {
        let message: Value = serde_json::from_str(&prompt.claude().unwrap()).unwrap();
        let parts = message["message"]["content"].as_array().unwrap();
        let part = |part: &Value| match part["source"]["data"].as_str() {
            Some(data) => {
                let bytes = BASE64_STANDARD.decode(data).unwrap();
                format!("<{}>", String::from_utf8(bytes).unwrap())
            }
            None => part["text"].as_str().unwrap().to_owned(),
        };
        parts.iter().map(part).collect()
    }

    #[test]
    fn each_image_has_the_number_of_its_marker() {
        let (dir, images) = images("prompt-places");
        // The answer of an earlier agent does not place an image. An image
        // whose marker is gone still goes with the prompt.
        let prompt = Prompt {
            instruction: "/fix 雪 [Image #3] [Image #9] [Image #] like [Image #3]",
            results: "\n\nEarlier: [Image #2]",
            images: &images,
        };
        assert_eq!(
            claude(&prompt),
            [
                "[Image #2]:",
                "<2>",
                "[Image #3]:",
                "<3>",
                "/fix 雪 [Image #3] [Image #9] [Image #] like [Image #3]\n\nEarlier: [Image #2]",
            ]
        );
        assert_eq!(
            prompt.codex().unwrap(),
            "/fix 雪 [Image #2] [Image #9] [Image #] like [Image #2]\n\nEarlier: [Image #2]"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }
}
